import { randomUUID } from 'node:crypto';
import { fromZodError, WorkflowsError, type Logger } from '@mariachi/core';
import { matchesScope, newRecordId, newWorkflowRunId, normalizeScope, scopeKey } from '../ids';
import { WorkflowRegistry } from '../registry';
import { replayWorkflowOnce } from '../replay';
import {
  systemWorkflowClock,
  type WorkflowBackend,
  type WorkflowClock,
  type WorkflowDefinition,
  type WorkflowEngineConfig,
  type WorkflowHistoryEvent,
  type WorkflowHistorySink,
  type WorkflowListFilter,
  type WorkflowLogRecord,
  type WorkflowRunRecord,
  type WorkflowRunState,
  type WorkflowScope,
  type WorkflowSignalRecord,
  type WorkflowStartOptions,
  type WorkflowStartResult,
  type WorkflowStepRecord,
  type WorkflowTimerRecord,
} from '../types';

const LIVE_STATES = new Set<WorkflowRunState>(['running', 'sleeping', 'waiting']);
const TERMINAL_STATES = new Set<WorkflowRunState>(['completed', 'failed', 'cancelled']);

interface StoredRun {
  record: WorkflowRunRecord;
  cancelRequested: boolean;
  nextEligibleAt: Date;
  steps: Map<number, WorkflowStepRecord>;
  signals: WorkflowSignalRecord[];
  timers: Map<number, WorkflowTimerRecord>;
  logs: WorkflowLogRecord[];
}

export interface MemoryWorkflowAdapterOptions extends Omit<WorkflowEngineConfig, 'adapter'> {
  /** Polling interval in ms when background worker is running. Default 20ms. */
  pollIntervalMs?: number;
  /** Concurrency of runs processed at once. Default 8. */
  concurrency?: number;
}

/**
 * In-memory durable workflow backend for unit tests and local development.
 * Keeps all state across `stopWorker()` / `startWorker()` restarts so sleep/crash/restart tests
 * exercise the exact same replay paths as Postgres and Restate.
 */
export class MemoryWorkflowAdapter implements WorkflowBackend {
  private readonly registry = new WorkflowRegistry();
  private readonly runs = new Map<string, StoredRun>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly activeLocks = new Set<string>();
  private readonly clock: WorkflowClock;
  private historySink?: WorkflowHistorySink;
  private readonly pollIntervalMs: number;
  private readonly concurrency: number;
  private running = false;
  private timerHandle?: ReturnType<typeof setInterval>;
  private readonly inflight = new Set<Promise<void>>();
  private draining = false;

  constructor(
    private readonly config: MemoryWorkflowAdapterOptions,
    private readonly logger: Logger,
  ) {
    this.clock = config.clock ?? systemWorkflowClock;
    this.historySink = config.historySink;
    this.pollIntervalMs = config.pollIntervalMs ?? 20;
    this.concurrency = Math.max(1, config.concurrency ?? 8);
  }

  setHistorySink(sink: WorkflowHistorySink | undefined): void {
    this.historySink = sink;
  }

  registerWorkflow<TInput, TOutput>(definition: WorkflowDefinition<TInput, TOutput>): void {
    this.registry.register(definition);
  }

  listRegisteredDefinitions(): Array<{ name: string; version: number }> {
    return this.registry.listDefinitions();
  }

  private async emit(event: WorkflowHistoryEvent): Promise<void> {
    if (!this.historySink) return;
    await this.historySink.record(event);
  }

  private liveKeyConflict(workflowName: string, key: string, scope: WorkflowScope, excludeRunId?: string): boolean {
    const sk = scopeKey(scope);
    for (const stored of this.runs.values()) {
      if (stored.record.id === excludeRunId) continue;
      if (
        stored.record.workflowName === workflowName &&
        stored.record.key === key &&
        scopeKey(stored.record.scope) === sk &&
        LIVE_STATES.has(stored.record.state)
      ) {
        return true;
      }
    }
    return false;
  }

  async start<TInput, TOutput>(
    workflow: WorkflowDefinition<TInput, TOutput> | string,
    input: TInput,
    options: WorkflowStartOptions = {},
  ): Promise<WorkflowStartResult> {
    const name = typeof workflow === 'string' ? workflow : workflow.name;
    const requestedVersion = options.version ?? (typeof workflow === 'string' ? undefined : workflow.version);
    const def = this.registry.require(name, requestedVersion);

    const parsed = def.input.safeParse(input);
    if (!parsed.success) {
      throw fromZodError(parsed.error, `Invalid input for workflow "${def.name}"`);
    }

    const scope = normalizeScope(options.scope);
    if (options.idempotencyKey) {
      const idemKey = `${scopeKey(scope)}|${def.name}|${options.idempotencyKey}`;
      const existingId = this.idempotencyIndex.get(idemKey);
      if (existingId) {
        const existing = this.runs.get(existingId);
        if (existing) {
          return { runId: existing.record.id, deduped: true, state: existing.record.state };
        }
      }
    }

    const now = this.clock.now();
    const runId = newWorkflowRunId(now.getTime());
    const traceId = options.traceId ?? randomUUID().replace(/-/g, '');
    const record: WorkflowRunRecord = {
      id: runId,
      workflowName: def.name,
      workflowVersion: def.version,
      key: options.key ?? null,
      idempotencyKey: options.idempotencyKey ?? null,
      scope,
      input: parsed.data,
      state: 'queued',
      cancelReason: null,
      traceId,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      updatedAt: now,
    };

    const stored: StoredRun = {
      record,
      cancelRequested: false,
      nextEligibleAt: now,
      steps: new Map(),
      signals: [],
      timers: new Map(),
      logs: [],
    };
    this.runs.set(runId, stored);
    if (options.idempotencyKey) {
      this.idempotencyIndex.set(`${scopeKey(scope)}|${def.name}|${options.idempotencyKey}`, runId);
    }

    await this.emit({ type: 'run.created', run: this.snapshot(stored), at: now });
    this.scheduleKick();
    return { runId, deduped: false, state: record.state };
  }

  async signal(runId: string, name: string, payload?: unknown, scope?: WorkflowScope): Promise<void> {
    const stored = this.runs.get(runId);
    if (!stored || !matchesScope(stored.record.scope, scope)) {
      throw new WorkflowsError('workflows/not-found', `Workflow run "${runId}" not found`);
    }
    if (TERMINAL_STATES.has(stored.record.state)) {
      return;
    }
    const now = this.clock.now();
    const sig: WorkflowSignalRecord = {
      id: newRecordId('wfs', now.getTime()),
      runId,
      name,
      payload: payload === undefined ? null : payload,
      receivedAt: now,
      consumedAt: null,
      consumedBySeq: null,
    };
    stored.signals.push(sig);
    await this.emit({
      type: 'signal.received',
      runId,
      workflowName: stored.record.workflowName,
      signalId: sig.id,
      name,
      payload: sig.payload,
      traceId: stored.record.traceId,
      scope: stored.record.scope,
      at: now,
    });

    if (stored.record.state === 'waiting') {
      stored.nextEligibleAt = now;
      this.scheduleKick();
    }
  }

  async cancel(runId: string, reason?: string, scope?: WorkflowScope): Promise<boolean> {
    const stored = this.runs.get(runId);
    if (!stored || !matchesScope(stored.record.scope, scope)) {
      return false;
    }
    if (TERMINAL_STATES.has(stored.record.state)) {
      return false;
    }
    const now = this.clock.now();
    stored.cancelRequested = true;
    stored.record.cancelReason = reason ?? null;
    stored.record.updatedAt = now;

    // If queued, sleeping, or waiting (not actively executing a step), cancel immediately on next turn.
    if (stored.record.state === 'queued') {
      const prev = stored.record.state;
      stored.record.state = 'cancelled';
      stored.record.finishedAt = now;
      await this.emit({
        type: 'run.state_changed',
        runId,
        workflowName: stored.record.workflowName,
        from: prev,
        to: 'cancelled',
        traceId: stored.record.traceId,
        scope: stored.record.scope,
        at: now,
      });
      await this.emit({
        type: 'run.cancelled',
        runId,
        workflowName: stored.record.workflowName,
        reason: stored.record.cancelReason ?? null,
        traceId: stored.record.traceId,
        scope: stored.record.scope,
        at: now,
      });
      this.scheduleKick();
      return true;
    }

    stored.nextEligibleAt = now;
    this.scheduleKick();
    return true;
  }

  async get(runId: string, scope?: WorkflowScope): Promise<WorkflowRunRecord | null> {
    const stored = this.runs.get(runId);
    if (!stored || !matchesScope(stored.record.scope, scope)) {
      return null;
    }
    return this.snapshot(stored);
  }

  async list(filter: WorkflowListFilter = {}): Promise<WorkflowRunRecord[]> {
    const states = filter.state ? (Array.isArray(filter.state) ? filter.state : [filter.state]) : null;
    const out: WorkflowRunRecord[] = [];
    for (const stored of this.runs.values()) {
      if (!matchesScope(stored.record.scope, filter.scope)) continue;
      if (filter.workflowName && stored.record.workflowName !== filter.workflowName) continue;
      if (filter.key !== undefined && stored.record.key !== filter.key) continue;
      if (states && !states.includes(stored.record.state)) continue;
      out.push(this.snapshot(stored));
    }
    out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? out.length;
    return out.slice(offset, offset + limit);
  }

  async connect(): Promise<void> {}

  async disconnect(): Promise<void> {
    await this.stopWorker();
  }

  async isHealthy(): Promise<boolean> {
    return true;
  }

  async startWorker(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.draining = false;
    this.timerHandle = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.timerHandle.unref?.();
    await this.tick();
  }

  async stopWorker(): Promise<void> {
    this.running = false;
    this.draining = true;
    if (this.timerHandle) {
      clearInterval(this.timerHandle);
      this.timerHandle = undefined;
    }
    if (this.inflight.size > 0) {
      await Promise.allSettled([...this.inflight]);
    }
  }

  private scheduleKick(): void {
    if (!this.running || this.draining) return;
    queueMicrotask(() => {
      if (this.running && !this.draining) {
        void this.tick();
      }
    });
  }

  /** Processes eligible runs once (useful in tests with fake clocks). */
  async tick(): Promise<number> {
    if (this.draining) return 0;
    const now = this.clock.now();
    let started = 0;

    // Sort FIFO by createdAt so queued keyed runs start strictly in arrival order.
    const candidates = [...this.runs.values()].sort(
      (a, b) => a.record.createdAt.getTime() - b.record.createdAt.getTime() || a.record.id.localeCompare(b.record.id),
    );

    for (const stored of candidates) {
      if (this.inflight.size >= this.concurrency) break;
      if (this.activeLocks.has(stored.record.id)) continue;
      if (!this.isEligible(stored, now)) continue;

      this.activeLocks.add(stored.record.id);
      started++;
      const task = this.processTurn(stored)
        .catch((err) => {
          this.logger.error({ runId: stored.record.id, error: (err as Error).message }, 'workflow turn error');
        })
        .finally(() => {
          this.activeLocks.delete(stored.record.id);
          this.inflight.delete(task);
          if (this.running && !this.draining) {
            this.scheduleKick();
          }
        });
      this.inflight.add(task);
    }

    if (this.inflight.size > 0 && !this.running) {
      await Promise.allSettled([...this.inflight]);
    }
    return started;
  }

  private isEligible(stored: StoredRun, now: Date): boolean {
    const { state, key, workflowName, scope } = stored.record;
    if (TERMINAL_STATES.has(state)) return false;

    if (state === 'queued') {
      if (key && this.liveKeyConflict(workflowName, key, scope, stored.record.id)) {
        return false;
      }
      return stored.nextEligibleAt.getTime() <= now.getTime();
    }

    if (state === 'running') {
      return stored.nextEligibleAt.getTime() <= now.getTime();
    }

    if (state === 'sleeping') {
      if (stored.cancelRequested) return true;
      return stored.nextEligibleAt.getTime() <= now.getTime();
    }

    if (state === 'waiting') {
      if (stored.cancelRequested) return true;
      // Check if an unconsumed signal matches the waiting step or if timeout is due.
      const waitingStep = [...stored.steps.values()].find((s) => s.kind === 'signal' && s.state === 'waiting');
      if (!waitingStep) return true;
      const hasMatchingSignal = stored.signals.some((s) => !s.consumedAt && s.name === waitingStep.name);
      if (hasMatchingSignal) return true;
      if (waitingStep.wakeAt && waitingStep.wakeAt.getTime() <= now.getTime()) return true;
      return false;
    }

    return false;
  }

  private async transitionState(stored: StoredRun, to: WorkflowRunState, now: Date): Promise<void> {
    const from = stored.record.state;
    if (from === to) return;
    stored.record.state = to;
    stored.record.updatedAt = now;
    await this.emit({
      type: 'run.state_changed',
      runId: stored.record.id,
      workflowName: stored.record.workflowName,
      from,
      to,
      traceId: stored.record.traceId,
      scope: stored.record.scope,
      at: now,
    });
  }

  private async processTurn(stored: StoredRun): Promise<void> {
    const now = this.clock.now();
    const def = this.registry.get(stored.record.workflowName, stored.record.workflowVersion);
    if (!def) {
      // Definition version not registered on this worker; leave untouched for another worker.
      return;
    }

    if (stored.record.state === 'queued') {
      if (stored.record.key && this.liveKeyConflict(stored.record.workflowName, stored.record.key, stored.record.scope, stored.record.id)) {
        return;
      }
      if (!stored.record.startedAt) {
        stored.record.startedAt = now;
      }
      await this.transitionState(stored, 'running', now);
      await this.emit({
        type: 'run.started',
        runId: stored.record.id,
        workflowName: stored.record.workflowName,
        workflowVersion: stored.record.workflowVersion,
        traceId: stored.record.traceId,
        scope: stored.record.scope,
        at: now,
      });
    } else if (stored.record.state === 'sleeping' || stored.record.state === 'waiting') {
      // Mark fired timers before replaying
      for (const timer of stored.timers.values()) {
        if (!timer.firedAt && timer.dueAt.getTime() <= now.getTime()) {
          timer.firedAt = now;
          await this.emit({
            type: 'timer.fired',
            runId: stored.record.id,
            workflowName: stored.record.workflowName,
            seq: timer.seq,
            name: timer.name,
            kind: timer.kind,
            traceId: stored.record.traceId,
            scope: stored.record.scope,
            at: now,
          });
        }
      }
      await this.transitionState(stored, 'running', now);
    }

    const outcome = await replayWorkflowOnce({
      definition: def,
      run: {
        id: stored.record.id,
        workflowName: stored.record.workflowName,
        workflowVersion: stored.record.workflowVersion,
        key: stored.record.key,
        scope: stored.record.scope,
        input: stored.record.input,
        traceId: stored.record.traceId,
        cancelRequested: stored.cancelRequested,
        cancelReason: stored.record.cancelReason,
      },
      journal: [...stored.steps.values()],
      signals: stored.signals,
      now,
      logger: this.logger,
      defaultStepRetry: this.config.defaultStepRetry,
      onStepStart: async ({ seq, name, attempt, maxAttempts }) => {
        // Persist in-flight attempt so a crash mid-step is observable in history
        const prev = stored.steps.get(seq);
        stored.steps.set(seq, {
          runId: stored.record.id,
          seq,
          name,
          kind: 'step',
          attempt,
          maxAttempts,
          state: 'running',
          startedAt: prev?.startedAt ?? now,
          finishedAt: null,
          updatedAt: now,
        });
        await this.emit({
          type: 'step.started',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          seq,
          name,
          kind: 'step',
          attempt,
          maxAttempts,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
      },
    });

    // Apply inline entries, consumed signals, and logs atomically.
    for (const entry of outcome.inlineEntries) {
      stored.steps.set(entry.seq, entry);
      if (entry.kind === 'sleep' && entry.state === 'completed') {
        await this.emit({
          type: 'step.completed',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          seq: entry.seq,
          name: entry.name,
          kind: 'sleep',
          attempt: 1,
          result: null,
          durationMs: 0,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
      } else if (entry.kind === 'signal' && entry.state === 'completed') {
        await this.emit({
          type: 'step.completed',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          seq: entry.seq,
          name: entry.name,
          kind: 'signal',
          attempt: 1,
          result: entry.result ?? null,
          durationMs: 0,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
      }
    }

    for (const consumed of outcome.consumedSignals) {
      const sig = stored.signals.find((s) => s.id === consumed.signalId);
      if (sig) {
        sig.consumedAt = now;
        sig.consumedBySeq = consumed.seq;
      }
      await this.emit({
        type: 'signal.consumed',
        runId: stored.record.id,
        workflowName: stored.record.workflowName,
        signalId: consumed.signalId,
        seq: consumed.seq,
        name: consumed.name,
        traceId: stored.record.traceId,
        scope: stored.record.scope,
        at: now,
      });
    }

    for (const log of outcome.logs) {
      stored.logs.push(log);
      await this.emit({
        type: 'log.recorded',
        runId: stored.record.id,
        workflowName: stored.record.workflowName,
        seq: log.seq,
        message: log.message,
        fields: log.fields,
        traceId: stored.record.traceId,
        scope: stored.record.scope,
        at: log.recordedAt,
      });
    }

    switch (outcome.kind) {
      case 'step_completed': {
        stored.steps.set(outcome.entry.seq, outcome.entry);
        stored.record.updatedAt = now;
        stored.nextEligibleAt = now;
        await this.emit({
          type: 'step.completed',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          seq: outcome.entry.seq,
          name: outcome.entry.name,
          kind: 'step',
          attempt: outcome.entry.attempt,
          result: outcome.entry.result,
          durationMs: outcome.durationMs,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
        break;
      }

      case 'step_retrying': {
        stored.steps.set(outcome.entry.seq, outcome.entry);
        stored.nextEligibleAt = outcome.nextAttemptAt;
        await this.transitionState(stored, 'sleeping', now);
        await this.emit({
          type: 'step.retrying',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          seq: outcome.entry.seq,
          name: outcome.entry.name,
          attempt: outcome.entry.attempt,
          maxAttempts: outcome.entry.maxAttempts,
          nextAttemptAt: outcome.nextAttemptAt,
          error: outcome.error,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
        break;
      }

      case 'step_failed': {
        stored.steps.set(outcome.entry.seq, outcome.entry);
        stored.nextEligibleAt = now;
        await this.emit({
          type: 'step.failed',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          seq: outcome.entry.seq,
          name: outcome.entry.name,
          attempt: outcome.entry.attempt,
          error: outcome.error,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
        break;
      }

      case 'sleep': {
        stored.steps.set(outcome.entry.seq, outcome.entry);
        stored.nextEligibleAt = outcome.wakeAt;
        stored.timers.set(outcome.entry.seq, {
          id: newRecordId('wft', now.getTime()),
          runId: stored.record.id,
          seq: outcome.entry.seq,
          name: outcome.entry.name,
          kind: 'sleep',
          dueAt: outcome.wakeAt,
          firedAt: null,
        });
        await this.transitionState(stored, 'sleeping', now);
        await this.emit({
          type: 'timer.scheduled',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          seq: outcome.entry.seq,
          name: outcome.entry.name,
          kind: 'sleep',
          dueAt: outcome.wakeAt,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
        break;
      }

      case 'wait_signal': {
        stored.steps.set(outcome.entry.seq, outcome.entry);
        if (outcome.timeoutAt) {
          stored.nextEligibleAt = outcome.timeoutAt;
          stored.timers.set(outcome.entry.seq, {
            id: newRecordId('wft', now.getTime()),
            runId: stored.record.id,
            seq: outcome.entry.seq,
            name: outcome.entry.name,
            kind: 'signal_timeout',
            dueAt: outcome.timeoutAt,
            firedAt: null,
          });
          await this.emit({
            type: 'timer.scheduled',
            runId: stored.record.id,
            workflowName: stored.record.workflowName,
            seq: outcome.entry.seq,
            name: outcome.entry.name,
            kind: 'signal_timeout',
            dueAt: outcome.timeoutAt,
            traceId: stored.record.traceId,
            scope: stored.record.scope,
            at: now,
          });
        }
        await this.transitionState(stored, 'waiting', now);
        break;
      }

      case 'completed': {
        stored.record.output = outcome.output;
        stored.record.finishedAt = now;
        await this.transitionState(stored, 'completed', now);
        await this.emit({
          type: 'run.completed',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          output: outcome.output,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
        break;
      }

      case 'failed': {
        stored.record.error = outcome.error;
        stored.record.finishedAt = now;
        await this.transitionState(stored, 'failed', now);
        await this.emit({
          type: 'run.failed',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          error: outcome.error,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
        break;
      }

      case 'cancelled': {
        stored.record.cancelReason = outcome.reason;
        stored.record.finishedAt = now;
        await this.transitionState(stored, 'cancelled', now);
        await this.emit({
          type: 'run.cancelled',
          runId: stored.record.id,
          workflowName: stored.record.workflowName,
          reason: outcome.reason,
          traceId: stored.record.traceId,
          scope: stored.record.scope,
          at: now,
        });
        break;
      }
    }
  }

  private snapshot(stored: StoredRun): WorkflowRunRecord {
    return {
      ...stored.record,
      scope: { ...stored.record.scope },
      steps: [...stored.steps.values()].sort((a, b) => a.seq - b.seq).map((s) => ({ ...s })),
      signals: stored.signals.map((s) => ({ ...s })),
      logs: stored.logs.map((l) => ({ ...l })),
    };
  }
}
