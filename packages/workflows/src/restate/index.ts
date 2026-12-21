import { randomUUID } from 'node:crypto';
import { createContext, fromZodError, MariachiError, pathSegment, WorkflowsError, type Logger } from '@mariachi/core';
import { computeRetryDelayMs, parseDurationMs, resolveWakeAt } from '../duration';
import { matchesScope, newRecordId, newWorkflowRunId, normalizeScope, scopeKey } from '../ids';
import { WorkflowRegistry } from '../registry';
import { serializeStepJson, toErrorInfo } from '../replay';
import {
  systemWorkflowClock,
  WORKFLOW_MAX_STEPS,
  type DurationInput,
  type WorkflowBackend,
  type WorkflowClock,
  type WorkflowContext,
  type WorkflowDefinition,
  type WorkflowEngineConfig,
  type WorkflowErrorInfo,
  type WorkflowHistoryEvent,
  type WorkflowHistorySink,
  type WorkflowListFilter,
  type WorkflowLogRecord,
  type WorkflowRetryConfig,
  type WorkflowRunRecord,
  type WorkflowRunState,
  type WorkflowScope,
  type WorkflowSignalRecord,
  type WorkflowStartOptions,
  type WorkflowStartResult,
  type WorkflowStepOptions,
  type WorkflowStepRecord,
  type WorkflowWaitForSignalOptions,
} from '../types';

/**
 * Minimal structural subset of a Restate Workflow/Object context.
 * All Restate types and SDK interactions remain strictly inside `src/restate/`.
 */
export interface RestateDurableContext {
  run<T>(
    name: string,
    action: () => Promise<T> | T,
    options?: {
      maxRetryAttempts?: number;
      initialRetryInterval?: number;
      maxRetryInterval?: number;
    },
  ): Promise<T>;
  sleep(ms: number, name?: string): Promise<void>;
  promise<T>(name: string): {
    get(): Promise<T>;
    resolve(value: T): void;
    reject(reason: string): void;
  };
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): void;
  date: { now(): Promise<number> };
  rand: { uuidv4(): string };
  /** Optional race primitive (maps to RestatePromise.race in @restatedev/restate-sdk). */
  race?<T>(promises: Array<Promise<T>>): Promise<T>;
}

export interface RestateRunEnvelope {
  runId: string;
  workflowName: string;
  workflowVersion: number;
  key: string | null;
  scope: Required<WorkflowScope>;
  input: unknown;
  traceId: string;
}

export interface RestateWorkflowConfig extends Omit<WorkflowEngineConfig, 'adapter'> {
  /** Restate ingress base URL (e.g. "http://127.0.0.1:8080"). Omit to run with the local embedded Restate driver. */
  ingressUrl?: string;
  /** Restate admin base URL (e.g. "http://127.0.0.1:9070") for health checks and invocation cancellation. */
  adminUrl?: string;
  /** Registered Restate orchestrator service name. Default "MariachiWorkflowOrchestrator". */
  serviceName?: string;
  /** Optional bearer token for Restate ingress/admin requests. */
  authToken?: string;
  /** Custom fetch implementation (defaults to global fetch). */
  fetch?: typeof fetch;
  /** Optional custom Restate transport (overrides HTTP/embedded transport). */
  transport?: RestateTransport;
  /** Poll interval in ms for embedded driver timers. Default 20ms. */
  pollIntervalMs?: number;
}

export interface RestateTransport {
  invokeRun(objectKey: string, envelope: RestateRunEnvelope, idempotencyKey?: string): Promise<{ invocationId: string }>;
  deliverSignal(objectKey: string, runId: string, name: string, payload: unknown): Promise<void>;
  requestCancel(objectKey: string, runId: string, invocationId: string | undefined, reason: string | null): Promise<void>;
  isHealthy(): Promise<boolean>;
  startWorker?(executor: (envelope: RestateRunEnvelope, rctx: RestateDurableContext) => Promise<unknown>): Promise<void>;
  stopWorker?(): Promise<void>;
  tick?(): Promise<void>;
}

interface LocalRunMeta {
  record: WorkflowRunRecord;
  objectKey: string;
  invocationId?: string;
  steps: Map<number, WorkflowStepRecord>;
  signals: WorkflowSignalRecord[];
  logs: WorkflowLogRecord[];
  cancelRequested: boolean;
}

const TERMINAL_STATES = new Set<WorkflowRunState>(['completed', 'failed', 'cancelled']);
const NON_RETRYABLE_CODES = new Set([
  'workflows/step-result-too-large',
  'workflows/non-serializable-result',
  'workflows/nondeterministic',
  'workflows/max-steps-exceeded',
]);

/**
 * Restate HTTP Ingress + Admin transport.
 * Sends workflow starts, signals, and cancellations to a real Restate server running our
 * single orchestrator service (`createRestateOrchestratorHandlers`).
 */
export class RestateHttpTransport implements RestateTransport {
  private readonly fetchImpl: typeof fetch;
  private readonly ingressUrl: string;
  private readonly adminUrl?: string;
  private readonly serviceName: string;
  private readonly authToken?: string;

  constructor(opts: {
    ingressUrl: string;
    adminUrl?: string;
    serviceName: string;
    authToken?: string;
    fetch?: typeof fetch;
  }) {
    this.ingressUrl = opts.ingressUrl.replace(/\/+$/, '');
    this.adminUrl = opts.adminUrl?.replace(/\/+$/, '');
    this.serviceName = opts.serviceName;
    this.authToken = opts.authToken;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json', ...extra };
    if (this.authToken) h.authorization = `Bearer ${this.authToken}`;
    return h;
  }

  async invokeRun(
    objectKey: string,
    envelope: RestateRunEnvelope,
    idempotencyKey?: string,
  ): Promise<{ invocationId: string }> {
    const url = `${this.ingressUrl}/${pathSegment(this.serviceName)}/${pathSegment(objectKey)}/run/send`;
    const headers = this.headers(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {});
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(envelope),
      redirect: 'manual',
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new WorkflowsError('workflows/restate-ingress-failed', `Restate ingress returned ${res.status}: ${body.slice(0, 300)}`);
    }
    const json = (await res.json().catch(() => ({}))) as { invocationId?: string };
    return { invocationId: json.invocationId ?? envelope.runId };
  }

  async deliverSignal(objectKey: string, runId: string, name: string, payload: unknown): Promise<void> {
    const url = `${this.ingressUrl}/${pathSegment(this.serviceName)}/${pathSegment(objectKey)}/signal`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ runId, name, payload: payload ?? null }),
      redirect: 'manual',
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new WorkflowsError('workflows/restate-signal-failed', `Restate signal failed (${res.status}): ${body.slice(0, 300)}`);
    }
  }

  async requestCancel(
    objectKey: string,
    runId: string,
    invocationId: string | undefined,
    reason: string | null,
  ): Promise<void> {
    const url = `${this.ingressUrl}/${pathSegment(this.serviceName)}/${pathSegment(objectKey)}/cancel`;
    await this.fetchImpl(url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ runId, reason }),
      redirect: 'manual',
    }).catch(() => {});

    if (this.adminUrl && invocationId) {
      await this.fetchImpl(`${this.adminUrl}/invocations/${pathSegment(invocationId)}?mode=cancel`, {
        method: 'DELETE',
        headers: this.headers(),
        redirect: 'manual',
      }).catch(() => {});
    }
  }

  async isHealthy(): Promise<boolean> {
    const target = this.adminUrl ? `${this.adminUrl}/health` : `${this.ingressUrl}/restate/health`;
    try {
      const res = await this.fetchImpl(target, { method: 'GET', headers: this.headers(), redirect: 'manual' });
      return res.ok;
    } catch {
      return false;
    }
  }
}

interface EmbeddedJournalEntry {
  kind: 'run' | 'sleep' | 'promise' | 'date' | 'uuid';
  name: string;
  done: boolean;
  value?: unknown;
  error?: WorkflowErrorInfo;
  wakeAtMs?: number;
}

interface EmbeddedObjectQueue {
  running: boolean;
  queue: Array<{ envelope: RestateRunEnvelope }>;
}

interface EmbeddedInvocation {
  objectKey: string;
  envelope: RestateRunEnvelope;
  journal: EmbeddedJournalEntry[];
  state: Map<string, unknown>;
  promises: Map<string, { resolved: boolean; value?: unknown }>;
  active: boolean;
  finished: boolean;
  nextWakeAtMs: number;
  cancelRequested: boolean;
  cancelReason: string | null;
}

/**
 * Embedded Restate-semantics transport for conformance and unit testing without Docker.
 * Models Restate Virtual Object serialization (one active run per objectKey, queued behind it),
 * durable journal replay (steps, sleeps, promises, deterministic rand/date), and durable timers
 * that survive `stopWorker()` / `startWorker()` restarts.
 */
export class EmbeddedRestateTransport implements RestateTransport {
  private readonly clock: WorkflowClock;
  private readonly pollIntervalMs: number;
  private readonly objects = new Map<string, EmbeddedObjectQueue>();
  private readonly invocations = new Map<string, EmbeddedInvocation>();
  private executor?: (envelope: RestateRunEnvelope, rctx: RestateDurableContext) => Promise<unknown>;
  private running = false;
  private draining = false;
  private timer?: ReturnType<typeof setInterval>;
  private readonly inflight = new Set<Promise<void>>();

  constructor(opts: { clock?: WorkflowClock; pollIntervalMs?: number } = {}) {
    this.clock = opts.clock ?? systemWorkflowClock;
    this.pollIntervalMs = opts.pollIntervalMs ?? 20;
  }

  async invokeRun(objectKey: string, envelope: RestateRunEnvelope): Promise<{ invocationId: string }> {
    let obj = this.objects.get(objectKey);
    if (!obj) {
      obj = { running: false, queue: [] };
      this.objects.set(objectKey, obj);
    }
    const inv: EmbeddedInvocation = {
      objectKey,
      envelope,
      journal: [],
      state: new Map(),
      promises: new Map(),
      active: false,
      finished: false,
      nextWakeAtMs: this.clock.now().getTime(),
      cancelRequested: false,
      cancelReason: null,
    };
    this.invocations.set(envelope.runId, inv);
    obj.queue.push({ envelope });
    this.kick();
    return { invocationId: envelope.runId };
  }

  async deliverSignal(_objectKey: string, runId: string, name: string, payload: unknown): Promise<void> {
    const inv = this.invocations.get(runId);
    if (!inv || inv.finished) return;
    const signals = ((inv.state.get('signals') as Array<{ id: string; name: string; payload: unknown; consumed: boolean }>) ?? []).slice();
    signals.push({ id: newRecordId('wfs', this.clock.now().getTime()), name, payload: payload ?? null, consumed: false });
    inv.state.set('signals', signals);
    // Resolve any waiting promise for this signal name
    for (const [pKey, pState] of inv.promises.entries()) {
      if (!pState.resolved && pKey.startsWith(`signal:${name}:`)) {
        pState.resolved = true;
        pState.value = payload ?? null;
        break;
      }
    }
    inv.nextWakeAtMs = this.clock.now().getTime();
    this.kick();
  }

  async requestCancel(_objectKey: string, runId: string, _invocationId: string | undefined, reason: string | null): Promise<void> {
    const inv = this.invocations.get(runId);
    if (!inv || inv.finished) return;
    inv.cancelRequested = true;
    inv.cancelReason = reason;
    inv.state.set('cancelRequested', true);
    inv.state.set('cancelReason', reason);
    inv.nextWakeAtMs = this.clock.now().getTime();
    this.kick();
  }

  async isHealthy(): Promise<boolean> {
    return true;
  }

  async startWorker(executor: (envelope: RestateRunEnvelope, rctx: RestateDurableContext) => Promise<unknown>): Promise<void> {
    this.executor = executor;
    if (this.running) return;
    this.running = true;
    this.draining = false;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    await this.tick();
  }

  async stopWorker(): Promise<void> {
    this.running = false;
    this.draining = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.inflight.size > 0) {
      await Promise.allSettled([...this.inflight]);
    }
  }

  private kick(): void {
    if (!this.running || this.draining) return;
    queueMicrotask(() => {
      if (this.running && !this.draining) void this.tick();
    });
  }

  async tick(): Promise<void> {
    if (this.draining || !this.executor) return;
    const nowMs = this.clock.now().getTime();

    // Activate queued runs for idle virtual objects (FIFO per key)
    for (const obj of this.objects.values()) {
      if (!obj.running && obj.queue.length > 0) {
        const next = obj.queue.shift();
        if (next) {
          const inv = this.invocations.get(next.envelope.runId);
          if (inv && !inv.finished) {
            obj.running = true;
            inv.active = true;
          }
        }
      }
    }

    for (const inv of this.invocations.values()) {
      if (!inv.active || inv.finished) continue;
      if (inv.nextWakeAtMs > nowMs && !inv.cancelRequested) continue;
      if (this.inFlightFor(inv.envelope.runId)) continue;

      const task = this.driveInvocation(inv).finally(() => {
        this.inflight.delete(task);
        this.inFlightRunIds.delete(inv.envelope.runId);
        if (this.running && !this.draining) this.kick();
      });
      this.inFlightRunIds.add(inv.envelope.runId);
      this.inflight.add(task);
    }

    if (this.inflight.size > 0 && !this.running) {
      await Promise.allSettled([...this.inflight]);
    }
  }

  private readonly inFlightRunIds = new Set<string>();
  private inFlightFor(runId: string): boolean {
    return this.inFlightRunIds.has(runId);
  }

  private async driveInvocation(inv: EmbeddedInvocation): Promise<void> {
    if (!this.executor) return;
    let cursor = 0;
    let suspended = false;
    let resolveTurn!: () => void;
    const suspendPromise = new Promise<void>((r) => {
      resolveTurn = r;
    });

    const pause = <T>(wakeAtMs: number): Promise<T> => {
      suspended = true;
      inv.nextWakeAtMs = wakeAtMs;
      resolveTurn();
      return new Promise<T>(() => {});
    };

    const clock = this.clock;
    const rctx: RestateDurableContext = {
      async run<T>(name: string, action: () => Promise<T> | T): Promise<T> {
        const idx = cursor++;
        const existing = inv.journal[idx];
        if (existing) {
          if (existing.kind !== 'run' || existing.name !== name) {
            throw new WorkflowsError(
              'workflows/nondeterministic',
              `Restate nondeterministic replay at ${idx}: expected ${existing.kind}("${existing.name}"), got run("${name}")`,
            );
          }
          if (existing.done) {
            if (existing.error) {
              throw new WorkflowsError(existing.error.code ?? 'workflows/step-failed', existing.error.message);
            }
            return existing.value as T;
          }
        }
        const val = await action();
        inv.journal[idx] = { kind: 'run', name, done: true, value: val };
        return val;
      },

      async sleep(ms: number, name = '__sleep__'): Promise<void> {
        const idx = cursor++;
        const nowMs = clock.now().getTime();
        const existing = inv.journal[idx];
        if (existing) {
          if (existing.kind !== 'sleep' || existing.name !== name) {
            throw new WorkflowsError(
              'workflows/nondeterministic',
              `Restate nondeterministic replay at ${idx}: expected ${existing.kind}("${existing.name}"), got sleep("${name}")`,
            );
          }
          if (existing.done) return;
          if (existing.wakeAtMs !== undefined && nowMs >= existing.wakeAtMs) {
            existing.done = true;
            return;
          }
          if (inv.cancelRequested) return;
          return pause<void>(existing.wakeAtMs ?? nowMs + ms);
        }
        const wakeAtMs = nowMs + Math.max(0, ms);
        if (wakeAtMs <= nowMs) {
          inv.journal[idx] = { kind: 'sleep', name, done: true, wakeAtMs };
          return;
        }
        inv.journal[idx] = { kind: 'sleep', name, done: false, wakeAtMs };
        return pause<void>(wakeAtMs);
      },

      promise<T>(name: string) {
        if (!inv.promises.has(name)) {
          inv.promises.set(name, { resolved: false });
        }
        return {
          async get(): Promise<T> {
            const idx = cursor++;
            const existing = inv.journal[idx];
            if (existing) {
              if (existing.kind !== 'promise' || existing.name !== name) {
                throw new WorkflowsError(
                  'workflows/nondeterministic',
                  `Restate nondeterministic replay at ${idx}: expected ${existing.kind}("${existing.name}"), got promise("${name}")`,
                );
              }
              if (existing.done) return existing.value as T;
            }
            const pState = inv.promises.get(name);
            if (pState?.resolved) {
              inv.journal[idx] = { kind: 'promise', name, done: true, value: pState.value };
              return pState.value as T;
            }
            if (inv.cancelRequested) {
              return pause<T>(clock.now().getTime());
            }
            inv.journal[idx] = { kind: 'promise', name, done: false };
            return pause<T>(Number.MAX_SAFE_INTEGER);
          },
          resolve(value: T) {
            inv.promises.set(name, { resolved: true, value });
          },
          reject() {
            inv.promises.set(name, { resolved: true, value: null });
          },
        };
      },

      async get<T>(key: string): Promise<T | null> {
        return (inv.state.get(key) as T | undefined) ?? null;
      },

      set<T>(key: string, value: T): void {
        inv.state.set(key, value);
      },

      date: {
        async now(): Promise<number> {
          const idx = cursor++;
          const existing = inv.journal[idx];
          if (existing) {
            if (existing.kind !== 'date') {
              throw new WorkflowsError(
                'workflows/nondeterministic',
                `Restate nondeterministic replay at ${idx}: expected ${existing.kind}, got date`,
              );
            }
            return existing.value as number;
          }
          const value = clock.now().getTime();
          inv.journal[idx] = { kind: 'date', name: '__date__', done: true, value };
          return value;
        },
      },

      rand: {
        uuidv4(): string {
          const idx = cursor++;
          const existing = inv.journal[idx];
          if (existing) {
            if (existing.kind !== 'uuid') {
              throw new WorkflowsError(
                'workflows/nondeterministic',
                `Restate nondeterministic replay at ${idx}: expected ${existing.kind}, got uuid`,
              );
            }
            return existing.value as string;
          }
          const value = randomUUID();
          inv.journal[idx] = { kind: 'uuid', name: '__uuid__', done: true, value };
          return value;
        },
      },
    };

    const runPromise = this.executor(inv.envelope, rctx).then(
      () => {
        if (!suspended) {
          inv.finished = true;
          inv.active = false;
          const obj = this.objects.get(inv.objectKey);
          if (obj) obj.running = false;
        }
      },
      () => {
        if (!suspended) {
          inv.finished = true;
          inv.active = false;
          const obj = this.objects.get(inv.objectKey);
          if (obj) obj.running = false;
        }
      },
    );
    runPromise.catch(() => {});

    await Promise.race([runPromise, suspendPromise]);
  }
}

/**
 * Restate-backed durable workflow adapter.
 *
 * Isolates all Restate concepts (Virtual Objects for `key`, durable `run` blocks for `step`,
 * timers for `sleep`, durable promises + buffered state for `waitForSignal`, idempotency headers)
 * strictly inside `@mariachi/workflows/restate`.
 *
 * Only this single orchestrator service is registered with Restate — customer apps never touch
 * Restate's protocol or endpoints.
 */
export class RestateWorkflowAdapter implements WorkflowBackend {
  readonly serviceName: string;
  private readonly registry = new WorkflowRegistry();
  private readonly runs = new Map<string, LocalRunMeta>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly clock: WorkflowClock;
  private historySink?: WorkflowHistorySink;
  private readonly transport: RestateTransport;

  constructor(
    private readonly config: RestateWorkflowConfig,
    private readonly logger: Logger,
  ) {
    this.serviceName = config.serviceName ?? 'MariachiWorkflowOrchestrator';
    this.clock = config.clock ?? systemWorkflowClock;
    this.historySink = config.historySink;
    if (config.transport) {
      this.transport = config.transport;
    } else if (config.ingressUrl) {
      this.transport = new RestateHttpTransport({
        ingressUrl: config.ingressUrl,
        adminUrl: config.adminUrl,
        serviceName: this.serviceName,
        authToken: config.authToken,
        fetch: config.fetch,
      });
    } else {
      this.transport = new EmbeddedRestateTransport({
        clock: this.clock,
        pollIntervalMs: config.pollIntervalMs,
      });
    }
  }

  setHistorySink(sink: WorkflowHistorySink | undefined): void {
    this.historySink = sink;
  }

  registerWorkflow<TInput, TOutput>(definition: WorkflowDefinition<TInput, TOutput>): void {
    this.registry.register(definition);
  }

  private async emit(event: WorkflowHistoryEvent): Promise<void> {
    if (!this.historySink) return;
    await this.historySink.record(event);
  }

  private async transitionState(meta: LocalRunMeta, to: WorkflowRunState, at: Date): Promise<void> {
    const from = meta.record.state;
    if (from === to) return;
    meta.record.state = to;
    meta.record.updatedAt = at;
    await this.emit({
      type: 'run.state_changed',
      runId: meta.record.id,
      workflowName: meta.record.workflowName,
      from,
      to,
      traceId: meta.record.traceId,
      scope: meta.record.scope,
      at,
    });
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
    const sk = scopeKey(scope);
    if (options.idempotencyKey) {
      const idemKey = `${sk}|${def.name}|${options.idempotencyKey}`;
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
    const key = options.key ?? null;
    // Keyed runs share one Restate Virtual Object so Restate serializes them strictly; unkeyed runs get their own key.
    const objectKey = key ? `key:${sk}:${def.name}:${key}` : `run:${runId}`;

    const record: WorkflowRunRecord = {
      id: runId,
      workflowName: def.name,
      workflowVersion: def.version,
      key,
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
    const meta: LocalRunMeta = {
      record,
      objectKey,
      steps: new Map(),
      signals: [],
      logs: [],
      cancelRequested: false,
    };
    this.runs.set(runId, meta);
    if (options.idempotencyKey) {
      this.idempotencyIndex.set(`${sk}|${def.name}|${options.idempotencyKey}`, runId);
    }

    await this.emit({ type: 'run.created', run: this.snapshot(meta), at: now });

    const envelope: RestateRunEnvelope = {
      runId,
      workflowName: def.name,
      workflowVersion: def.version,
      key,
      scope,
      input: parsed.data,
      traceId,
    };
    const { invocationId } = await this.transport.invokeRun(objectKey, envelope, options.idempotencyKey);
    meta.invocationId = invocationId;

    return { runId, deduped: false, state: meta.record.state };
  }

  async signal(runId: string, name: string, payload?: unknown, scope?: WorkflowScope): Promise<void> {
    const meta = this.runs.get(runId);
    if (!meta || !matchesScope(meta.record.scope, scope)) {
      throw new WorkflowsError('workflows/not-found', `Workflow run "${runId}" not found`);
    }
    if (TERMINAL_STATES.has(meta.record.state)) return;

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
    meta.signals.push(sig);
    await this.emit({
      type: 'signal.received',
      runId,
      workflowName: meta.record.workflowName,
      signalId: sig.id,
      name,
      payload: sig.payload,
      traceId: meta.record.traceId,
      scope: meta.record.scope,
      at: now,
    });

    await this.transport.deliverSignal(meta.objectKey, runId, name, sig.payload);
  }

  async cancel(runId: string, reason?: string, scope?: WorkflowScope): Promise<boolean> {
    const meta = this.runs.get(runId);
    if (!meta || !matchesScope(meta.record.scope, scope)) return false;
    if (TERMINAL_STATES.has(meta.record.state)) return false;

    const now = this.clock.now();
    meta.cancelRequested = true;
    meta.record.cancelReason = reason ?? null;
    meta.record.updatedAt = now;

    if (meta.record.state === 'queued') {
      meta.record.finishedAt = now;
      await this.transitionState(meta, 'cancelled', now);
      await this.emit({
        type: 'run.cancelled',
        runId,
        workflowName: meta.record.workflowName,
        reason: meta.record.cancelReason ?? null,
        traceId: meta.record.traceId,
        scope: meta.record.scope,
        at: now,
      });
    }

    await this.transport.requestCancel(meta.objectKey, runId, meta.invocationId, meta.record.cancelReason ?? null);
    return true;
  }

  async get(runId: string, scope?: WorkflowScope): Promise<WorkflowRunRecord | null> {
    const meta = this.runs.get(runId);
    if (!meta || !matchesScope(meta.record.scope, scope)) return null;
    return this.snapshot(meta);
  }

  async list(filter: WorkflowListFilter = {}): Promise<WorkflowRunRecord[]> {
    const states = filter.state ? (Array.isArray(filter.state) ? filter.state : [filter.state]) : null;
    const out: WorkflowRunRecord[] = [];
    for (const meta of this.runs.values()) {
      if (!matchesScope(meta.record.scope, filter.scope)) continue;
      if (filter.workflowName && meta.record.workflowName !== filter.workflowName) continue;
      if (filter.key !== undefined && meta.record.key !== filter.key) continue;
      if (states && !states.includes(meta.record.state)) continue;
      out.push(this.snapshot(meta));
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
    return this.transport.isHealthy();
  }

  async startWorker(): Promise<void> {
    if (this.transport.startWorker) {
      await this.transport.startWorker((envelope, rctx) => this.executeOnRestateContext(envelope, rctx));
    }
  }

  async stopWorker(): Promise<void> {
    if (this.transport.stopWorker) {
      await this.transport.stopWorker();
    }
  }

  /** Drives the embedded Restate transport once (useful in fake-clock tests). */
  async tick(): Promise<void> {
    await this.transport.tick?.();
  }

  /**
   * Returns handlers ready to bind onto a Restate Virtual Object (`restate.object({ name, handlers })`).
   * Only this orchestrator service is ever registered with Restate.
   */
  createOrchestratorHandlers() {
    return {
      run: async (rctx: RestateDurableContext, envelope: RestateRunEnvelope) => {
        return this.executeOnRestateContext(envelope, rctx);
      },
      signal: async (rctx: RestateDurableContext, req: { runId: string; name: string; payload: unknown }) => {
        const signals =
          ((await rctx.get<Array<{ id: string; runId: string; name: string; payload: unknown; consumed: boolean }>>('signals')) ??
            []).slice();
        signals.push({
          id: newRecordId('wfs', this.clock.now().getTime()),
          runId: req.runId,
          name: req.name,
          payload: req.payload ?? null,
          consumed: false,
        });
        rctx.set('signals', signals);
        const waitingSeq = await rctx.get<number>(`waiting:${req.runId}:${req.name}`);
        if (waitingSeq !== null) {
          rctx.promise(`signal:${req.name}:${waitingSeq}`).resolve(req.payload ?? null);
        }
      },
      cancel: async (rctx: RestateDurableContext, req: { runId: string; reason: string | null }) => {
        rctx.set(`cancel:${req.runId}`, { requested: true, reason: req.reason });
      },
    };
  }

  /**
   * Binds this adapter's single orchestrator Virtual Object onto a `@restatedev/restate-sdk` endpoint.
   * Dynamically imports `@restatedev/restate-sdk` only when called so apps not using Restate never load it.
   */
  async createRestateService(): Promise<unknown> {
    const sdkName = '@restatedev/restate-sdk';
    const restate = (await import(/* @vite-ignore */ sdkName)) as {
      object: (def: { name: string; handlers: Record<string, unknown> }) => unknown;
    };
    const handlers = this.createOrchestratorHandlers();
    return restate.object({
      name: this.serviceName,
      handlers,
    });
  }

  /**
   * Executes one workflow run inside a Restate durable context, translating every `ctx.*` primitive
   * to Restate's journaled primitives while keeping our own history sink and determinism rules.
   */
  async executeOnRestateContext(envelope: RestateRunEnvelope, rctx: RestateDurableContext): Promise<unknown> {
    const def = this.registry.require(envelope.workflowName, envelope.workflowVersion);
    let meta = this.runs.get(envelope.runId);
    const startAt = this.clock.now();
    if (!meta) {
      meta = {
        record: {
          id: envelope.runId,
          workflowName: envelope.workflowName,
          workflowVersion: envelope.workflowVersion,
          key: envelope.key,
          idempotencyKey: null,
          scope: envelope.scope,
          input: envelope.input,
          state: 'queued',
          cancelReason: null,
          traceId: envelope.traceId,
          createdAt: startAt,
          startedAt: null,
          finishedAt: null,
          updatedAt: startAt,
        },
        objectKey: envelope.key ? `key:${scopeKey(envelope.scope)}:${envelope.workflowName}:${envelope.key}` : `run:${envelope.runId}`,
        steps: new Map(),
        signals: [],
        logs: [],
        cancelRequested: false,
      };
      this.runs.set(envelope.runId, meta);
    }

    if (meta.record.state === 'cancelled') {
      return { cancelled: true };
    }

    if (!meta.record.startedAt) {
      meta.record.startedAt = startAt;
      await this.transitionState(meta, 'running', startAt);
      await this.emit({
        type: 'run.started',
        runId: meta.record.id,
        workflowName: meta.record.workflowName,
        workflowVersion: meta.record.workflowVersion,
        traceId: meta.record.traceId,
        scope: meta.record.scope,
        at: startAt,
      });
    } else if (meta.record.state !== 'running') {
      await this.transitionState(meta, 'running', startAt);
    }

    const activeMeta = meta;
    let cursor = 0;
    const checkCancelled = async (): Promise<boolean> => {
      if (activeMeta.cancelRequested) return true;
      const flag = await rctx.get<boolean>('cancelRequested');
      if (flag) {
        activeMeta.cancelRequested = true;
        activeMeta.record.cancelReason = (await rctx.get<string>('cancelReason')) ?? activeMeta.record.cancelReason ?? null;
        return true;
      }
      const perRun = await rctx.get<{ requested: boolean; reason: string | null }>(`cancel:${envelope.runId}`);
      if (perRun?.requested) {
        activeMeta.cancelRequested = true;
        activeMeta.record.cancelReason = perRun.reason ?? activeMeta.record.cancelReason ?? null;
        return true;
      }
      return false;
    };

    const assertStepShape = (seq: number, kind: WorkflowStepRecord['kind'], name: string): void => {
      const existing = activeMeta.steps.get(seq);
      if (existing && (existing.kind !== kind || existing.name !== name)) {
        throw new WorkflowsError(
          'workflows/nondeterministic',
          `Nondeterministic replay at seq ${seq}: expected ${existing.kind}("${existing.name}"), got ${kind}("${name}")`,
        );
      }
      if (seq >= WORKFLOW_MAX_STEPS) {
        throw new WorkflowsError(
          'workflows/max-steps-exceeded',
          `Workflow run "${envelope.runId}" exceeded the maximum of ${WORKFLOW_MAX_STEPS} recorded steps`,
        );
      }
    };

    let currentDeterministicNow = new Date(await rctx.date.now());
    const baseCtx = createContext({
      traceId: envelope.traceId,
      tenantId: envelope.scope.tenantId,
      userId: null,
      scopes: [],
      identityType: 'system',
      logger: this.logger.child({ runId: envelope.runId, workflow: envelope.workflowName, traceId: envelope.traceId }),
    });

    const workflowCtx: WorkflowContext = {
      ...baseCtx,
      runId: envelope.runId,
      workflowName: envelope.workflowName,
      workflowVersion: envelope.workflowVersion,
      key: envelope.key,
      scope: envelope.scope,

      step: async <T>(name: string, fn: () => Promise<T> | T, stepOpts?: WorkflowStepOptions): Promise<T> => {
        const seq = cursor++;
        assertStepShape(seq, 'step', name);

        const retryPolicy: WorkflowRetryConfig = {
          retries: stepOpts?.retries ?? def.defaultStepRetry?.retries ?? this.config.defaultStepRetry?.retries ?? 0,
          backoff: stepOpts?.backoff ?? def.defaultStepRetry?.backoff ?? this.config.defaultStepRetry?.backoff ?? 'exponential',
          delay: stepOpts?.delay ?? def.defaultStepRetry?.delay ?? this.config.defaultStepRetry?.delay,
          maxDelay: stepOpts?.maxDelay ?? def.defaultStepRetry?.maxDelay ?? this.config.defaultStepRetry?.maxDelay,
        };
        const maxAttempts = Math.max(1, retryPolicy.retries + 1);

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          const existing = activeMeta.steps.get(seq);
          const alreadyCompleted = existing?.state === 'completed';
          const alreadyFailed = existing?.state === 'failed';
          const isReplayingAttempt = existing !== undefined && (alreadyCompleted || alreadyFailed || attempt <= existing.attempt);

          if (!isReplayingAttempt && (await checkCancelled())) {
            throw new WorkflowsError('workflows/cancelled', activeMeta.record.cancelReason ?? 'Workflow cancelled');
          }

          const attemptNow = this.clock.now();
          if (!isReplayingAttempt) {
            await this.emit({
              type: 'step.started',
              runId: envelope.runId,
              workflowName: envelope.workflowName,
              seq,
              name,
              kind: 'step',
              attempt,
              maxAttempts,
              traceId: envelope.traceId,
              scope: envelope.scope,
              at: attemptNow,
            });
          }

          const wallStart = Date.now();
          type AttemptBox = { ok: true; value: T } | { ok: false; error: WorkflowErrorInfo };
          const box = await rctx.run<AttemptBox>(`step:${seq}:${name}:attempt:${attempt}`, async () => {
            try {
              const raw =
                stepOpts?.timeout !== undefined
                  ? await Promise.race([
                      Promise.resolve().then(fn),
                      new Promise<never>((_, reject) => {
                        const ms = parseDurationMs(stepOpts.timeout!);
                        const t = setTimeout(() => {
                          reject(new WorkflowsError('workflows/step-timeout', `Step "${name}" timed out after ${ms}ms`));
                        }, ms);
                        t.unref?.();
                      }),
                    ])
                  : await fn();
              return { ok: true as const, value: serializeStepJson(raw, name).value as T };
            } catch (err) {
              return { ok: false as const, error: toErrorInfo(err) };
            }
          });

          if (box.ok) {
            if (!alreadyCompleted) {
              const finishedAt = this.clock.now();
              const durationMs = Math.max(0, Date.now() - wallStart);
              activeMeta.steps.set(seq, {
                runId: envelope.runId,
                seq,
                name,
                kind: 'step',
                attempt,
                maxAttempts,
                state: 'completed',
                result: box.value,
                startedAt: existing?.startedAt ?? attemptNow,
                finishedAt,
                updatedAt: finishedAt,
              });
              await this.emit({
                type: 'step.completed',
                runId: envelope.runId,
                workflowName: envelope.workflowName,
                seq,
                name,
                kind: 'step',
                attempt,
                result: box.value,
                durationMs,
                traceId: envelope.traceId,
                scope: envelope.scope,
                at: finishedAt,
              });
            }
            currentDeterministicNow = new Date(await rctx.date.now());
            return box.value;
          }

          const info = box.error;
          const nonRetryable =
            (info.code !== undefined && NON_RETRYABLE_CODES.has(info.code)) ||
            (info.code !== undefined && (stepOpts?.nonRetryableCodes?.includes(info.code) ?? false));

          if (!nonRetryable && attempt < maxAttempts) {
            const delayMs = computeRetryDelayMs(attempt, retryPolicy);
            const failAt = this.clock.now();
            const nextAttemptAt = new Date(failAt.getTime() + delayMs);
            if (!isReplayingAttempt) {
              activeMeta.steps.set(seq, {
                runId: envelope.runId,
                seq,
                name,
                kind: 'step',
                attempt,
                maxAttempts,
                state: 'retrying',
                error: info,
                wakeAt: nextAttemptAt,
                startedAt: existing?.startedAt ?? attemptNow,
                finishedAt: null,
                updatedAt: failAt,
              });
              await this.transitionState(activeMeta, 'sleeping', failAt);
              await this.emit({
                type: 'step.retrying',
                runId: envelope.runId,
                workflowName: envelope.workflowName,
                seq,
                name,
                attempt,
                maxAttempts,
                nextAttemptAt,
                error: info,
                traceId: envelope.traceId,
                scope: envelope.scope,
                at: failAt,
              });
            }
            await rctx.sleep(delayMs, `retry:${seq}:${attempt}`);
            await this.transitionState(activeMeta, 'running', this.clock.now());
            if (await checkCancelled()) {
              throw new WorkflowsError('workflows/cancelled', activeMeta.record.cancelReason ?? 'Workflow cancelled');
            }
            continue;
          }

          if (!alreadyFailed) {
            const failAt = this.clock.now();
            activeMeta.steps.set(seq, {
              runId: envelope.runId,
              seq,
              name,
              kind: 'step',
              attempt,
              maxAttempts,
              state: 'failed',
              error: info,
              startedAt: existing?.startedAt ?? attemptNow,
              finishedAt: failAt,
              updatedAt: failAt,
            });
            await this.emit({
              type: 'step.failed',
              runId: envelope.runId,
              workflowName: envelope.workflowName,
              seq,
              name,
              attempt,
              error: info,
              traceId: envelope.traceId,
              scope: envelope.scope,
              at: failAt,
            });
          }
          throw new WorkflowsError(info.code ?? 'workflows/step-failed', info.message);
        }
        throw new WorkflowsError('workflows/step-failed', `Step "${name}" exhausted retries`);
      },

      sleep: async (name: string, durationOrUntil: DurationInput | Date): Promise<void> => {
        const seq = cursor++;
        assertStepShape(seq, 'sleep', name);
        const existing = activeMeta.steps.get(seq);
        const alreadyCompleted = existing?.state === 'completed';

        if (!alreadyCompleted && (await checkCancelled())) {
          throw new WorkflowsError('workflows/cancelled', activeMeta.record.cancelReason ?? 'Workflow cancelled');
        }

        const now = this.clock.now();
        const wakeAt = existing?.wakeAt ?? resolveWakeAt(durationOrUntil, now);
        const ms = Math.max(0, wakeAt.getTime() - now.getTime());

        if (!existing) {
          activeMeta.steps.set(seq, {
            runId: envelope.runId,
            seq,
            name,
            kind: 'sleep',
            attempt: 1,
            maxAttempts: 1,
            state: 'waiting',
            wakeAt,
            startedAt: now,
            finishedAt: null,
            updatedAt: now,
          });
          await this.transitionState(activeMeta, 'sleeping', now);
          await this.emit({
            type: 'timer.scheduled',
            runId: envelope.runId,
            workflowName: envelope.workflowName,
            seq,
            name,
            kind: 'sleep',
            dueAt: wakeAt,
            traceId: envelope.traceId,
            scope: envelope.scope,
            at: now,
          });
        }

        await rctx.sleep(ms, `sleep:${seq}:${name}`);

        if (!alreadyCompleted) {
          if (await checkCancelled()) {
            throw new WorkflowsError('workflows/cancelled', activeMeta.record.cancelReason ?? 'Workflow cancelled');
          }
          const doneAt = this.clock.now();
          activeMeta.steps.set(seq, {
            runId: envelope.runId,
            seq,
            name,
            kind: 'sleep',
            attempt: 1,
            maxAttempts: 1,
            state: 'completed',
            wakeAt,
            startedAt: existing?.startedAt ?? now,
            finishedAt: doneAt,
            updatedAt: doneAt,
          });
          await this.transitionState(activeMeta, 'running', doneAt);
          await this.emit({
            type: 'timer.fired',
            runId: envelope.runId,
            workflowName: envelope.workflowName,
            seq,
            name,
            kind: 'sleep',
            traceId: envelope.traceId,
            scope: envelope.scope,
            at: doneAt,
          });
          await this.emit({
            type: 'step.completed',
            runId: envelope.runId,
            workflowName: envelope.workflowName,
            seq,
            name,
            kind: 'sleep',
            attempt: 1,
            result: null,
            durationMs: 0,
            traceId: envelope.traceId,
            scope: envelope.scope,
            at: doneAt,
          });
        }
        currentDeterministicNow = new Date(await rctx.date.now());
      },

      waitForSignal: async <T = unknown>(name: string, waitOpts?: WorkflowWaitForSignalOptions): Promise<T | null> => {
        const seq = cursor++;
        assertStepShape(seq, 'signal', name);
        const existing = activeMeta.steps.get(seq);
        const alreadyCompleted = existing?.state === 'completed';

        if (!alreadyCompleted && (await checkCancelled())) {
          throw new WorkflowsError('workflows/cancelled', activeMeta.record.cancelReason ?? 'Workflow cancelled');
        }

        const now = this.clock.now();
        // Check if a buffered signal is available (or was previously consumed via buffered path on replay).
        const bufferedRef = !existing ? activeMeta.signals.find((s) => !s.consumedAt && s.name === name) : undefined;
        const wasBufferedReplay = existing?.state === 'completed' && existing.wakeAt === undefined;

        if (bufferedRef || wasBufferedReplay) {
          // Record buffered signal consumption through rctx.run so replays stay aligned
          const payload = await rctx.run<T | null>(`signal-buffered:${seq}:${name}`, () =>
            ((bufferedRef ? bufferedRef.payload : existing?.result) ?? null) as T | null,
          );
          if (bufferedRef) {
            bufferedRef.consumedAt = now;
            bufferedRef.consumedBySeq = seq;
            activeMeta.steps.set(seq, {
              runId: envelope.runId,
              seq,
              name,
              kind: 'signal',
              attempt: 1,
              maxAttempts: 1,
              state: 'completed',
              result: payload,
              startedAt: now,
              finishedAt: now,
              updatedAt: now,
            });
            await this.emit({
              type: 'signal.consumed',
              runId: envelope.runId,
              workflowName: envelope.workflowName,
              signalId: bufferedRef.id,
              seq,
              name,
              traceId: envelope.traceId,
              scope: envelope.scope,
              at: now,
            });
            await this.emit({
              type: 'step.completed',
              runId: envelope.runId,
              workflowName: envelope.workflowName,
              seq,
              name,
              kind: 'signal',
              attempt: 1,
              result: payload,
              durationMs: 0,
              traceId: envelope.traceId,
              scope: envelope.scope,
              at: now,
            });
          }
          currentDeterministicNow = new Date(await rctx.date.now());
          return payload;
        }

        const timeoutMs = waitOpts?.timeout !== undefined ? parseDurationMs(waitOpts.timeout) : null;
        const timeoutAt = existing?.wakeAt ?? (timeoutMs !== null ? new Date(now.getTime() + timeoutMs) : null);

        if (!existing) {
          activeMeta.steps.set(seq, {
            runId: envelope.runId,
            seq,
            name,
            kind: 'signal',
            attempt: 1,
            maxAttempts: 1,
            state: 'waiting',
            wakeAt: timeoutAt,
            startedAt: now,
            finishedAt: null,
            updatedAt: now,
          });
          await this.transitionState(activeMeta, 'waiting', now);
          if (timeoutAt) {
            await this.emit({
              type: 'timer.scheduled',
              runId: envelope.runId,
              workflowName: envelope.workflowName,
              seq,
              name,
              kind: 'signal_timeout',
              dueAt: timeoutAt,
              traceId: envelope.traceId,
              scope: envelope.scope,
              at: now,
            });
          }
        }

        rctx.set(`waiting:${envelope.runId}:${name}`, seq);
        const promiseKey = `signal:${name}:${seq}`;
        let result: T | null = null;

        if (timeoutAt !== null) {
          type RaceOutcome = { timedOut: false; value: T } | { timedOut: true };
          const remainingMs = Math.max(0, timeoutAt.getTime() - this.clock.now().getTime());
          const sigPromise: Promise<RaceOutcome> = rctx
            .promise<T>(promiseKey)
            .get()
            .then((v) => ({ timedOut: false as const, value: v }));
          const timerPromise: Promise<RaceOutcome> = rctx
            .sleep(remainingMs, `signal-timeout:${seq}:${name}`)
            .then(() => ({ timedOut: true as const }));
          const winner = rctx.race
            ? await rctx.race<RaceOutcome>([sigPromise, timerPromise])
            : await Promise.race([sigPromise, timerPromise]);
          result = winner.timedOut ? null : ((winner.value ?? null) as T | null);
        } else {
          result = ((await rctx.promise<T>(promiseKey).get()) ?? null) as T | null;
        }

        if (!alreadyCompleted) {
          if (await checkCancelled()) {
            throw new WorkflowsError('workflows/cancelled', activeMeta.record.cancelReason ?? 'Workflow cancelled');
          }
          const doneAt = this.clock.now();
          const sigRecord = activeMeta.signals.find((s) => !s.consumedAt && s.name === name);
          if (sigRecord && result !== null) {
            sigRecord.consumedAt = doneAt;
            sigRecord.consumedBySeq = seq;
            await this.emit({
              type: 'signal.consumed',
              runId: envelope.runId,
              workflowName: envelope.workflowName,
              signalId: sigRecord.id,
              seq,
              name,
              traceId: envelope.traceId,
              scope: envelope.scope,
              at: doneAt,
            });
          } else if (timeoutAt && result === null) {
            await this.emit({
              type: 'timer.fired',
              runId: envelope.runId,
              workflowName: envelope.workflowName,
              seq,
              name,
              kind: 'signal_timeout',
              traceId: envelope.traceId,
              scope: envelope.scope,
              at: doneAt,
            });
          }

          activeMeta.steps.set(seq, {
            runId: envelope.runId,
            seq,
            name,
            kind: 'signal',
            attempt: 1,
            maxAttempts: 1,
            state: 'completed',
            result,
            wakeAt: timeoutAt,
            startedAt: existing?.startedAt ?? now,
            finishedAt: doneAt,
            updatedAt: doneAt,
          });
          await this.transitionState(activeMeta, 'running', doneAt);
          await this.emit({
            type: 'step.completed',
            runId: envelope.runId,
            workflowName: envelope.workflowName,
            seq,
            name,
            kind: 'signal',
            attempt: 1,
            result,
            durationMs: 0,
            traceId: envelope.traceId,
            scope: envelope.scope,
            at: doneAt,
          });
        }
        currentDeterministicNow = new Date(await rctx.date.now());
        return result;
      },

      now: (): Date => {
        const seq = cursor++;
        assertStepShape(seq, 'now', '__now__');
        const existing = activeMeta.steps.get(seq);
        if (existing) return new Date(String(existing.result));
        const iso = currentDeterministicNow.toISOString();
        activeMeta.steps.set(seq, {
          runId: envelope.runId,
          seq,
          name: '__now__',
          kind: 'now',
          attempt: 1,
          maxAttempts: 1,
          state: 'completed',
          result: iso,
          startedAt: currentDeterministicNow,
          finishedAt: currentDeterministicNow,
          updatedAt: currentDeterministicNow,
        });
        return new Date(iso);
      },

      uuid: (): string => {
        const seq = cursor++;
        assertStepShape(seq, 'uuid', '__uuid__');
        const value = rctx.rand.uuidv4();
        const existing = activeMeta.steps.get(seq);
        if (existing) return String(existing.result);
        const now = this.clock.now();
        activeMeta.steps.set(seq, {
          runId: envelope.runId,
          seq,
          name: '__uuid__',
          kind: 'uuid',
          attempt: 1,
          maxAttempts: 1,
          state: 'completed',
          result: value,
          startedAt: now,
          finishedAt: now,
          updatedAt: now,
        });
        return value;
      },

      log: (message: string, fields?: Record<string, unknown>): void => {
        const maxSeq = activeMeta.steps.size > 0 ? Math.max(...activeMeta.steps.keys()) : -1;
        if (cursor > maxSeq) {
          const at = this.clock.now();
          const log: WorkflowLogRecord = {
            id: newRecordId('wfl', at.getTime()),
            runId: envelope.runId,
            seq: cursor,
            message,
            fields,
            recordedAt: at,
          };
          activeMeta.logs.push(log);
          void this.emit({
            type: 'log.recorded',
            runId: envelope.runId,
            workflowName: envelope.workflowName,
            seq: cursor,
            message,
            fields,
            traceId: envelope.traceId,
            scope: envelope.scope,
            at,
          });
        }
      },
    };

    try {
      const rawOutput = await def.run(workflowCtx, envelope.input);
      // Detect early return nondeterminism if previously completed steps were skipped.
      const maxSeq = activeMeta.steps.size > 0 ? Math.max(...activeMeta.steps.keys()) : -1;
      if (maxSeq >= 0 && cursor <= maxSeq) {
        throw new WorkflowsError(
          'workflows/nondeterministic',
          `Nondeterministic replay: workflow "${envelope.workflowName}" returned at seq ${cursor} before recorded seq ${maxSeq}`,
        );
      }

      const { value: output } = serializeStepJson(rawOutput, '__output__');
      const doneAt = this.clock.now();
      activeMeta.record.output = output;
      activeMeta.record.finishedAt = doneAt;
      await this.transitionState(activeMeta, 'completed', doneAt);
      await this.emit({
        type: 'run.completed',
        runId: envelope.runId,
        workflowName: envelope.workflowName,
        output,
        traceId: envelope.traceId,
        scope: envelope.scope,
        at: doneAt,
      });
      return output;
    } catch (err) {
      const failAt = this.clock.now();
      const info = toErrorInfo(err);
      if (info.code === 'workflows/cancelled' || activeMeta.cancelRequested) {
        activeMeta.record.finishedAt = failAt;
        await this.transitionState(activeMeta, 'cancelled', failAt);
        await this.emit({
          type: 'run.cancelled',
          runId: envelope.runId,
          workflowName: envelope.workflowName,
          reason: activeMeta.record.cancelReason ?? null,
          traceId: envelope.traceId,
          scope: envelope.scope,
          at: failAt,
        });
        return { cancelled: true };
      }

      activeMeta.record.error = info;
      activeMeta.record.finishedAt = failAt;
      await this.transitionState(activeMeta, 'failed', failAt);
      await this.emit({
        type: 'run.failed',
        runId: envelope.runId,
        workflowName: envelope.workflowName,
        error: info,
        traceId: envelope.traceId,
        scope: envelope.scope,
        at: failAt,
      });
      return { failed: info };
    }
  }

  private snapshot(meta: LocalRunMeta): WorkflowRunRecord {
    return {
      ...meta.record,
      scope: { ...meta.record.scope },
      steps: [...meta.steps.values()].sort((a, b) => a.seq - b.seq).map((s) => ({ ...s })),
      signals: meta.signals.map((s) => ({ ...s })),
      logs: meta.logs.map((l) => ({ ...l })),
    };
  }
}

export function createRestateWorkflowEngine(
  config: RestateWorkflowConfig,
  logger: Logger,
): RestateWorkflowAdapter {
  return new RestateWorkflowAdapter(config, logger);
}
