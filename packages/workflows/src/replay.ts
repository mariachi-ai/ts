import { randomUUID } from 'node:crypto';
import { createContext, MariachiError, WorkflowsError, type Logger } from '@mariachi/core';
import { computeRetryDelayMs, parseDurationMs, resolveWakeAt } from './duration';
import { newRecordId, normalizeScope } from './ids';
import {
  WORKFLOW_MAX_STEP_BYTES,
  WORKFLOW_MAX_STEPS,
  type DurationInput,
  type WorkflowContext,
  type WorkflowDefinition,
  type WorkflowErrorInfo,
  type WorkflowLogRecord,
  type WorkflowRetryConfig,
  type WorkflowScope,
  type WorkflowSignalRecord,
  type WorkflowStepOptions,
  type WorkflowStepRecord,
  type WorkflowWaitForSignalOptions,
} from './types';

export interface ReplayRunInput {
  id: string;
  workflowName: string;
  workflowVersion: number;
  key: string | null;
  scope: WorkflowScope;
  input: unknown;
  traceId: string;
  cancelRequested?: boolean;
  cancelReason?: string | null;
}

export interface ReplayConsumedSignal {
  signalId: string;
  seq: number;
  name: string;
}

export interface ReplayTurnBase {
  /** Deterministic inline entries (now, uuid, newly-resolved sleeps/signals) to persist atomically. */
  inlineEntries: WorkflowStepRecord[];
  consumedSignals: ReplayConsumedSignal[];
  logs: WorkflowLogRecord[];
}

export type ReplayTurnOutcome = ReplayTurnBase &
  (
    | { kind: 'step_completed'; entry: WorkflowStepRecord; durationMs: number }
    | { kind: 'step_retrying'; entry: WorkflowStepRecord; nextAttemptAt: Date; error: WorkflowErrorInfo }
    | { kind: 'step_failed'; entry: WorkflowStepRecord; error: WorkflowErrorInfo }
    | { kind: 'sleep'; entry: WorkflowStepRecord; wakeAt: Date }
    | { kind: 'wait_signal'; entry: WorkflowStepRecord; timeoutAt: Date | null }
    | { kind: 'completed'; output: unknown }
    | { kind: 'failed'; error: WorkflowErrorInfo }
    | { kind: 'cancelled'; reason: string | null }
  );

export interface ReplayOptions<TInput = any, TOutput = unknown> {
  definition: WorkflowDefinition<TInput, TOutput>;
  run: ReplayRunInput;
  journal: readonly WorkflowStepRecord[];
  signals: readonly WorkflowSignalRecord[];
  now: Date;
  logger: Logger;
  defaultStepRetry?: WorkflowRetryConfig;
  /** Called right before executing a step function (for history/tracing hooks). */
  onStepStart?: (info: { seq: number; name: string; attempt: number; maxAttempts: number }) => void | Promise<void>;
  /** Override UUID generation in deterministic tests. */
  uuidGenerator?: () => string;
}

export function serializeStepJson(value: unknown, stepName: string): { value: unknown; bytes: number } {
  let serialized: string;
  try {
    serialized = JSON.stringify(value === undefined ? null : value);
  } catch (err) {
    throw new WorkflowsError(
      'workflows/non-serializable-result',
      `Step "${stepName}" returned a value that cannot be JSON-serialized: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (serialized === undefined) serialized = 'null';
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes > WORKFLOW_MAX_STEP_BYTES) {
    throw new WorkflowsError(
      'workflows/step-result-too-large',
      `Step "${stepName}" result is ${bytes} bytes, exceeding the ${WORKFLOW_MAX_STEP_BYTES}-byte limit`,
    );
  }
  return { value: JSON.parse(serialized), bytes };
}

export function toErrorInfo(err: unknown): WorkflowErrorInfo {
  if (err instanceof MariachiError) {
    return { message: err.message, code: err.code, stack: err.stack };
  }
  if (err instanceof Error) {
    const rawCode = (err as Error & { code?: unknown }).code;
    const code = typeof rawCode === 'string' ? rawCode : undefined;
    return { message: err.message, code, stack: err.stack };
  }
  return { message: String(err) };
}

async function runStepWithTimeout<T>(fn: () => Promise<T> | T, timeout: DurationInput | undefined, stepName: string): Promise<T> {
  if (timeout === undefined) {
    return await fn();
  }
  const ms = parseDurationMs(timeout);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new WorkflowsError('workflows/step-timeout', `Step "${stepName}" timed out after ${ms}ms`));
        }, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const NON_RETRYABLE_INTERNAL_CODES = new Set([
  'workflows/step-result-too-large',
  'workflows/non-serializable-result',
  'workflows/nondeterministic',
  'workflows/max-steps-exceeded',
]);

/**
 * Replays `definition.run` against the recorded `journal` and `signals`, executing at most
 * ONE new step or suspending at the first unfulfilled `sleep` / `waitForSignal` / cancellation.
 *
 * Uses a never-settling promise + `Promise.race` on suspension so user `try/catch` blocks
 * never swallow internal suspension control flow while still catching real permanent step errors.
 */
export async function replayWorkflowOnce<TInput = any, TOutput = unknown>(
  opts: ReplayOptions<TInput, TOutput>,
): Promise<ReplayTurnOutcome> {
  const { definition, run, now, logger } = opts;
  const sortedJournal = [...opts.journal].sort((a, b) => a.seq - b.seq);
  const journalBySeq = new Map<number, WorkflowStepRecord>();
  for (const entry of sortedJournal) {
    journalBySeq.set(entry.seq, entry);
  }
  const maxRecordedSeq = sortedJournal.length > 0 ? sortedJournal[sortedJournal.length - 1].seq : -1;

  const availableSignals = [...opts.signals]
    .filter((s) => !s.consumedAt)
    .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
  const claimedSignalIds = new Set<string>();

  const inlineEntries: WorkflowStepRecord[] = [];
  const consumedSignals: ReplayConsumedSignal[] = [];
  const logs: WorkflowLogRecord[] = [];

  let cursor = 0;
  let settled = false;
  let resolveTurn!: (outcome: ReplayTurnOutcome) => void;
  const turnPromise = new Promise<ReplayTurnOutcome>((resolve) => {
    resolveTurn = resolve;
  });

  const finishTurn = (
    payload: Omit<ReplayTurnOutcome, keyof ReplayTurnBase> extends never ? never : Record<string, unknown>,
  ): void => {
    if (settled) return;
    settled = true;
    resolveTurn({ ...payload, inlineEntries, consumedSignals, logs } as ReplayTurnOutcome);
  };

  const suspend = <T>(payload: Record<string, unknown>): Promise<T> => {
    finishTurn(payload);
    return new Promise<T>(() => {});
  };

  const checkLimit = (seq: number): void => {
    if (seq >= WORKFLOW_MAX_STEPS) {
      throw new WorkflowsError(
        'workflows/max-steps-exceeded',
        `Workflow run "${run.id}" exceeded the maximum of ${WORKFLOW_MAX_STEPS} recorded steps`,
      );
    }
  };

  const assertDeterministic = (entry: WorkflowStepRecord, expectedKind: WorkflowStepRecord['kind'], expectedName: string): void => {
    if (entry.kind !== expectedKind || entry.name !== expectedName) {
      const err = new WorkflowsError(
        'workflows/nondeterministic',
        `Nondeterministic replay at seq ${entry.seq}: expected ${entry.kind}("${entry.name}"), got ${expectedKind}("${expectedName}")`,
      );
      finishTurn({ kind: 'failed', error: toErrorInfo(err) });
      throw err;
    }
  };

  const takeSignal = (name: string): WorkflowSignalRecord | undefined => {
    for (const sig of availableSignals) {
      if (sig.name === name && !claimedSignalIds.has(sig.id)) {
        claimedSignalIds.add(sig.id);
        return sig;
      }
    }
    return undefined;
  };

  const scope = normalizeScope(run.scope);
  const baseCtx = createContext({
    traceId: run.traceId,
    tenantId: scope.tenantId,
    userId: null,
    scopes: [],
    identityType: 'system',
    logger: logger.child({ runId: run.id, workflow: run.workflowName, traceId: run.traceId }),
  });

  const workflowCtx: WorkflowContext = {
    ...baseCtx,
    runId: run.id,
    workflowName: run.workflowName,
    workflowVersion: run.workflowVersion,
    key: run.key,
    scope,

    async step<T>(name: string, fn: () => Promise<T> | T, stepOpts?: WorkflowStepOptions): Promise<T> {
      const seq = cursor++;
      const existing = journalBySeq.get(seq);

      if (existing) {
        assertDeterministic(existing, 'step', name);
        if (existing.state === 'completed') {
          return existing.result as T;
        }
        if (existing.state === 'failed') {
          throw new WorkflowsError(
            existing.error?.code ?? 'workflows/step-failed',
            existing.error?.message ?? `Step "${name}" failed`,
          );
        }
      }

      checkLimit(seq);

      if (run.cancelRequested) {
        return suspend<T>({ kind: 'cancelled', reason: run.cancelReason ?? null });
      }

      const retryPolicy: WorkflowRetryConfig = {
        retries: stepOpts?.retries ?? definition.defaultStepRetry?.retries ?? opts.defaultStepRetry?.retries ?? 0,
        backoff: stepOpts?.backoff ?? definition.defaultStepRetry?.backoff ?? opts.defaultStepRetry?.backoff ?? 'exponential',
        delay: stepOpts?.delay ?? definition.defaultStepRetry?.delay ?? opts.defaultStepRetry?.delay,
        maxDelay: stepOpts?.maxDelay ?? definition.defaultStepRetry?.maxDelay ?? opts.defaultStepRetry?.maxDelay,
      };
      const maxAttempts = Math.max(1, retryPolicy.retries + 1);
      const attempt = existing ? existing.attempt + 1 : 1;

      await opts.onStepStart?.({ seq, name, attempt, maxAttempts });

      const startedAt = now;
      const wallStart = Date.now();
      try {
        const rawResult = await runStepWithTimeout(fn, stepOpts?.timeout, name);
        const { value } = serializeStepJson(rawResult, name);
        const finishedAt = new Date(now.getTime() + Math.max(0, Date.now() - wallStart));
        const entry: WorkflowStepRecord = {
          runId: run.id,
          seq,
          name,
          kind: 'step',
          attempt,
          maxAttempts,
          state: 'completed',
          result: value,
          startedAt: existing?.startedAt ?? startedAt,
          finishedAt,
          updatedAt: finishedAt,
        };
        return suspend<T>({ kind: 'step_completed', entry, durationMs: Math.max(0, Date.now() - wallStart) });
      } catch (err) {
        const errorInfo = toErrorInfo(err);
        const isNonRetryable =
          (errorInfo.code !== undefined && NON_RETRYABLE_INTERNAL_CODES.has(errorInfo.code)) ||
          (errorInfo.code !== undefined && (stepOpts?.nonRetryableCodes?.includes(errorInfo.code) ?? false));
        const finishedAt = new Date(now.getTime() + Math.max(0, Date.now() - wallStart));

        if (!isNonRetryable && attempt < maxAttempts) {
          const delayMs = computeRetryDelayMs(attempt, retryPolicy);
          const nextAttemptAt = new Date(now.getTime() + delayMs);
          const entry: WorkflowStepRecord = {
            runId: run.id,
            seq,
            name,
            kind: 'step',
            attempt,
            maxAttempts,
            state: 'retrying',
            error: errorInfo,
            wakeAt: nextAttemptAt,
            startedAt: existing?.startedAt ?? startedAt,
            finishedAt: null,
            updatedAt: finishedAt,
          };
          return suspend<T>({ kind: 'step_retrying', entry, nextAttemptAt, error: errorInfo });
        }

        const entry: WorkflowStepRecord = {
          runId: run.id,
          seq,
          name,
          kind: 'step',
          attempt,
          maxAttempts,
          state: 'failed',
          error: errorInfo,
          startedAt: existing?.startedAt ?? startedAt,
          finishedAt,
          updatedAt: finishedAt,
        };
        return suspend<T>({ kind: 'step_failed', entry, error: errorInfo });
      }
    },

    async sleep(name: string, durationOrUntil: DurationInput | Date): Promise<void> {
      const seq = cursor++;
      const existing = journalBySeq.get(seq);

      if (existing) {
        assertDeterministic(existing, 'sleep', name);
        if (existing.state === 'completed') {
          return;
        }
        if (existing.wakeAt && now.getTime() >= existing.wakeAt.getTime()) {
          inlineEntries.push({
            ...existing,
            state: 'completed',
            finishedAt: now,
            updatedAt: now,
          });
          return;
        }
        if (run.cancelRequested) {
          return suspend<void>({ kind: 'cancelled', reason: run.cancelReason ?? null });
        }
        return suspend<void>({ kind: 'sleep', entry: existing, wakeAt: existing.wakeAt ?? now });
      }

      checkLimit(seq);

      if (run.cancelRequested) {
        return suspend<void>({ kind: 'cancelled', reason: run.cancelReason ?? null });
      }

      const wakeAt = resolveWakeAt(durationOrUntil, now);
      if (wakeAt.getTime() <= now.getTime()) {
        inlineEntries.push({
          runId: run.id,
          seq,
          name,
          kind: 'sleep',
          attempt: 1,
          maxAttempts: 1,
          state: 'completed',
          wakeAt,
          startedAt: now,
          finishedAt: now,
          updatedAt: now,
        });
        return;
      }

      const entry: WorkflowStepRecord = {
        runId: run.id,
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
      };
      return suspend<void>({ kind: 'sleep', entry, wakeAt });
    },

    async waitForSignal<T = unknown>(name: string, waitOpts?: WorkflowWaitForSignalOptions): Promise<T | null> {
      const seq = cursor++;
      const existing = journalBySeq.get(seq);

      if (existing) {
        assertDeterministic(existing, 'signal', name);
        if (existing.state === 'completed') {
          return (existing.result ?? null) as T | null;
        }
        const sig = takeSignal(name);
        if (sig) {
          consumedSignals.push({ signalId: sig.id, seq, name });
          inlineEntries.push({
            ...existing,
            state: 'completed',
            result: sig.payload ?? null,
            finishedAt: now,
            updatedAt: now,
          });
          return (sig.payload ?? null) as T | null;
        }
        if (existing.wakeAt && now.getTime() >= existing.wakeAt.getTime()) {
          inlineEntries.push({
            ...existing,
            state: 'completed',
            result: null,
            finishedAt: now,
            updatedAt: now,
          });
          return null;
        }
        if (run.cancelRequested) {
          return suspend<T | null>({ kind: 'cancelled', reason: run.cancelReason ?? null });
        }
        return suspend<T | null>({ kind: 'wait_signal', entry: existing, timeoutAt: existing.wakeAt ?? null });
      }

      checkLimit(seq);

      if (run.cancelRequested) {
        return suspend<T | null>({ kind: 'cancelled', reason: run.cancelReason ?? null });
      }

      const buffered = takeSignal(name);
      if (buffered) {
        consumedSignals.push({ signalId: buffered.id, seq, name });
        inlineEntries.push({
          runId: run.id,
          seq,
          name,
          kind: 'signal',
          attempt: 1,
          maxAttempts: 1,
          state: 'completed',
          result: buffered.payload ?? null,
          startedAt: now,
          finishedAt: now,
          updatedAt: now,
        });
        return (buffered.payload ?? null) as T | null;
      }

      const timeoutAt =
        waitOpts?.timeout !== undefined ? new Date(now.getTime() + parseDurationMs(waitOpts.timeout)) : null;

      if (timeoutAt && timeoutAt.getTime() <= now.getTime()) {
        inlineEntries.push({
          runId: run.id,
          seq,
          name,
          kind: 'signal',
          attempt: 1,
          maxAttempts: 1,
          state: 'completed',
          result: null,
          wakeAt: timeoutAt,
          startedAt: now,
          finishedAt: now,
          updatedAt: now,
        });
        return null;
      }

      const entry: WorkflowStepRecord = {
        runId: run.id,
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
      };
      return suspend<T | null>({ kind: 'wait_signal', entry, timeoutAt });
    },

    now(): Date {
      const seq = cursor++;
      const existing = journalBySeq.get(seq);
      if (existing) {
        assertDeterministic(existing, 'now', '__now__');
        return new Date(String(existing.result));
      }
      checkLimit(seq);
      const iso = now.toISOString();
      inlineEntries.push({
        runId: run.id,
        seq,
        name: '__now__',
        kind: 'now',
        attempt: 1,
        maxAttempts: 1,
        state: 'completed',
        result: iso,
        startedAt: now,
        finishedAt: now,
        updatedAt: now,
      });
      return new Date(iso);
    },

    uuid(): string {
      const seq = cursor++;
      const existing = journalBySeq.get(seq);
      if (existing) {
        assertDeterministic(existing, 'uuid', '__uuid__');
        return String(existing.result);
      }
      checkLimit(seq);
      const value = (opts.uuidGenerator ?? randomUUID)();
      inlineEntries.push({
        runId: run.id,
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

    log(message: string, fields?: Record<string, unknown>): void {
      // Only record logs when advancing past already-replayed entries so replays don't duplicate logs.
      if (cursor > maxRecordedSeq) {
        logs.push({
          id: newRecordId('wfl', now.getTime()),
          runId: run.id,
          seq: cursor,
          message,
          fields,
          recordedAt: now,
        });
      }
    },
  };

  const runPromise = Promise.resolve()
    .then(() => definition.run(workflowCtx, run.input as TInput))
    .then(
      (output) => {
        if (settled) return;
        // Detect truncation nondeterminism: workflow returned before replaying all completed steps.
        if (maxRecordedSeq >= 0 && cursor <= maxRecordedSeq) {
          const nextEntry = journalBySeq.get(cursor);
          const err = new WorkflowsError(
            'workflows/nondeterministic',
            `Nondeterministic replay: workflow "${run.workflowName}" returned at seq ${cursor}, but journal has recorded ${nextEntry?.kind ?? 'step'}("${nextEntry?.name ?? '?'}")`,
          );
          finishTurn({ kind: 'failed', error: toErrorInfo(err) });
          return;
        }
        const { value } = serializeStepJson(output, '__output__');
        finishTurn({ kind: 'completed', output: value });
      },
      (err) => {
        if (settled) return;
        finishTurn({ kind: 'failed', error: toErrorInfo(err) });
      },
    );

  // Prevent unhandled rejections if turnPromise wins the race first.
  runPromise.catch(() => {});

  return await turnPromise;
}
