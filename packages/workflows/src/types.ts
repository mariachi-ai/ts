import type { z } from 'zod';
import type { Context } from '@mariachi/core';

/** Maximum JSON byte size of a single step result (256 KiB). */
export const WORKFLOW_MAX_STEP_BYTES = 256 * 1024;

/** Maximum number of recorded entries (steps, sleeps, signals, now, uuid) per run. */
export const WORKFLOW_MAX_STEPS = 1_000;

/** A duration in milliseconds, or a shorthand string such as "500ms", "30s", "20m", "2h", "3d". */
export type DurationInput = number | string;

export type WorkflowBackoffKind = 'exponential' | 'linear' | 'fixed';

export interface WorkflowRetryConfig {
  /** Number of retries after the initial attempt (0 = no retries; total attempts = retries + 1). */
  retries: number;
  backoff?: WorkflowBackoffKind;
  /** Initial retry delay in ms or duration string. Default 1000ms. */
  delay?: DurationInput;
  /** Maximum backoff delay in ms or duration string. Default 60_000ms. */
  maxDelay?: DurationInput;
}

export interface WorkflowStepOptions {
  /** Retries after the first attempt. Default 0 (or workflow default). */
  retries?: number;
  backoff?: WorkflowBackoffKind;
  /** Initial retry delay in ms or duration string. */
  delay?: DurationInput;
  /** Maximum retry delay in ms or duration string. */
  maxDelay?: DurationInput;
  /** Step attempt timeout (e.g. "20m" or milliseconds). */
  timeout?: DurationInput;
  /** Error codes that must fail immediately without retry. */
  nonRetryableCodes?: string[];
}

export interface WorkflowWaitForSignalOptions {
  /** Maximum time to wait before returning `null`. Omit to wait indefinitely. */
  timeout?: DurationInput;
}

/**
 * Scope isolating a workflow run's visibility and keys.
 * Every read (`get`, `list`) is filtered by the fields supplied in the query scope.
 */
export interface WorkflowScope {
  tenantId?: string | null;
  workspaceId?: string | null;
  projectId?: string | null;
  environment?: string | null;
  machineId?: string | null;
}

export type WorkflowRunState =
  | 'queued'
  | 'running'
  | 'sleeping'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type WorkflowStepKind = 'step' | 'sleep' | 'signal' | 'now' | 'uuid';

export type WorkflowStepState =
  | 'running'
  | 'retrying'
  | 'waiting'
  | 'completed'
  | 'failed';

export interface WorkflowErrorInfo {
  message: string;
  code?: string;
  stack?: string;
}

export interface WorkflowStepRecord {
  runId: string;
  seq: number;
  name: string;
  kind: WorkflowStepKind;
  attempt: number;
  maxAttempts: number;
  state: WorkflowStepState;
  result?: unknown;
  error?: WorkflowErrorInfo;
  wakeAt?: Date | null;
  startedAt: Date;
  finishedAt?: Date | null;
  updatedAt: Date;
}

export interface WorkflowSignalRecord {
  id: string;
  runId: string;
  name: string;
  payload: unknown;
  receivedAt: Date;
  consumedAt?: Date | null;
  consumedBySeq?: number | null;
}

export interface WorkflowTimerRecord {
  id: string;
  runId: string;
  seq: number;
  name: string;
  kind: 'sleep' | 'signal_timeout';
  dueAt: Date;
  firedAt?: Date | null;
}

export interface WorkflowLogRecord {
  id: string;
  runId: string;
  seq: number;
  message: string;
  fields?: Record<string, unknown>;
  recordedAt: Date;
}

export interface WorkflowRunRecord {
  id: string;
  workflowName: string;
  workflowVersion: number;
  key: string | null;
  idempotencyKey: string | null;
  scope: WorkflowScope;
  input: unknown;
  output?: unknown;
  error?: WorkflowErrorInfo;
  state: WorkflowRunState;
  cancelReason?: string | null;
  traceId: string;
  createdAt: Date;
  startedAt?: Date | null;
  finishedAt?: Date | null;
  updatedAt: Date;
  steps?: WorkflowStepRecord[];
  signals?: WorkflowSignalRecord[];
  logs?: WorkflowLogRecord[];
}

export interface WorkflowContext extends Context {
  readonly runId: string;
  readonly workflowName: string;
  readonly workflowVersion: number;
  readonly key: string | null;
  readonly scope: WorkflowScope;
  /** Runs `fn` at least once and memoizes its JSON result across replays. */
  step<T>(name: string, fn: () => Promise<T> | T, options?: WorkflowStepOptions): Promise<T>;
  /** Durably pauses execution until `durationOrUntil` without holding a worker. */
  sleep(name: string, durationOrUntil: DurationInput | Date): Promise<void>;
  /**
   * Durably waits for a signal named `name`.
   * Signals sent before the wait are buffered and returned immediately.
   * Returns `null` if `timeout` elapses before a signal arrives.
   */
  waitForSignal<T = unknown>(name: string, options?: WorkflowWaitForSignalOptions): Promise<T | null>;
  /** Deterministic recorded timestamp, replayed identically after crashes/restarts. */
  now(): Date;
  /** Deterministic recorded UUIDv4, replayed identically after crashes/restarts. */
  uuid(): string;
  /** Records a structured log entry in the run's durable history. */
  log(message: string, fields?: Record<string, unknown>): void;
}

export interface WorkflowDefinition<TInput = unknown, TOutput = unknown> {
  readonly name: string;
  readonly version: number;
  readonly input: z.ZodType<TInput, z.ZodTypeDef, unknown>;
  readonly defaultStepRetry?: WorkflowRetryConfig;
  readonly run: (ctx: WorkflowContext, input: TInput) => Promise<TOutput>;
}

export interface WorkflowStartOptions {
  /** At most one live run per (workflowName, key, scope); later starts queue behind it. */
  key?: string;
  /** Same idempotencyKey within scope returns the existing run instead of starting a new one. */
  idempotencyKey?: string;
  /** Scope isolating reads, keys, and idempotency. */
  scope?: WorkflowScope;
  /** Pin a specific registered workflow version; defaults to highest registered version. */
  version?: number;
  /** Trace id carried across the run and its steps. */
  traceId?: string;
}

export interface WorkflowStartResult {
  runId: string;
  deduped: boolean;
  state: WorkflowRunState;
}

export interface WorkflowListFilter {
  scope?: WorkflowScope;
  workflowName?: string;
  state?: WorkflowRunState | WorkflowRunState[];
  key?: string;
  limit?: number;
  offset?: number;
}

export interface WorkflowClock {
  now(): Date;
}

export const systemWorkflowClock: WorkflowClock = {
  now: () => new Date(),
};

export type WorkflowHistoryEvent =
  | { type: 'run.created'; run: WorkflowRunRecord; at: Date }
  | { type: 'run.started'; runId: string; workflowName: string; workflowVersion: number; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'run.state_changed'; runId: string; workflowName: string; from: WorkflowRunState; to: WorkflowRunState; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'run.completed'; runId: string; workflowName: string; output: unknown; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'run.failed'; runId: string; workflowName: string; error: WorkflowErrorInfo; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'run.cancelled'; runId: string; workflowName: string; reason: string | null; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'step.started'; runId: string; workflowName: string; seq: number; name: string; kind: WorkflowStepKind; attempt: number; maxAttempts: number; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'step.completed'; runId: string; workflowName: string; seq: number; name: string; kind: WorkflowStepKind; attempt: number; result: unknown; durationMs: number; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'step.retrying'; runId: string; workflowName: string; seq: number; name: string; attempt: number; maxAttempts: number; nextAttemptAt: Date; error: WorkflowErrorInfo; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'step.failed'; runId: string; workflowName: string; seq: number; name: string; attempt: number; error: WorkflowErrorInfo; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'timer.scheduled'; runId: string; workflowName: string; seq: number; name: string; kind: 'sleep' | 'signal_timeout'; dueAt: Date; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'timer.fired'; runId: string; workflowName: string; seq: number; name: string; kind: 'sleep' | 'signal_timeout'; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'signal.received'; runId: string; workflowName: string; signalId: string; name: string; payload: unknown; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'signal.consumed'; runId: string; workflowName: string; signalId: string; seq: number; name: string; traceId: string; scope: WorkflowScope; at: Date }
  | { type: 'log.recorded'; runId: string; workflowName: string; seq: number; message: string; fields?: Record<string, unknown>; traceId: string; scope: WorkflowScope; at: Date };

export interface WorkflowHistorySink {
  record(event: WorkflowHistoryEvent): void | Promise<void>;
}

export interface WorkflowEngineConfig {
  adapter: 'memory' | 'postgres' | 'restate' | 'http' | (string & {});
  clock?: WorkflowClock;
  historySink?: WorkflowHistorySink;
  /** Default step retry policy if neither workflow nor step sets one. */
  defaultStepRetry?: WorkflowRetryConfig;
}

export interface WorkflowBackend {
  registerWorkflow<TInput, TOutput>(definition: WorkflowDefinition<TInput, TOutput>): void;
  start<TInput, TOutput>(
    workflow: WorkflowDefinition<TInput, TOutput> | string,
    input: TInput,
    options?: WorkflowStartOptions,
  ): Promise<WorkflowStartResult>;
  signal(runId: string, name: string, payload?: unknown, scope?: WorkflowScope): Promise<void>;
  cancel(runId: string, reason?: string, scope?: WorkflowScope): Promise<boolean>;
  get(runId: string, scope?: WorkflowScope): Promise<WorkflowRunRecord | null>;
  list(filter?: WorkflowListFilter): Promise<WorkflowRunRecord[]>;
  setHistorySink?(sink: WorkflowHistorySink | undefined): void;
  startWorker(): Promise<void>;
  stopWorker(): Promise<void>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isHealthy(): Promise<boolean>;
}
