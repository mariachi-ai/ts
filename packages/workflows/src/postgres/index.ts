import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { fromZodError, WorkflowsError, type Logger } from '@mariachi/core';
import { compileTable, type DrizzleDb } from '@mariachi/database-postgres';
import { matchesScope, newRecordId, newWorkflowRunId, normalizeScope, scopeKey } from '../ids';
import { WorkflowRegistry } from '../registry';
import { replayWorkflowOnce } from '../replay';
import {
  workflowLogsTable,
  workflowRunsTable,
  workflowSignalsTable,
  workflowStepsTable,
  workflowTimersTable,
} from '../schema';
import {
  systemWorkflowClock,
  type WorkflowBackend,
  type WorkflowClock,
  type WorkflowDefinition,
  type WorkflowEngineConfig,
  type WorkflowErrorInfo,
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
  type WorkflowStepKind,
  type WorkflowStepRecord,
  type WorkflowStepState,
} from '../types';

export {
  workflowLogsTable,
  workflowRunsTable,
  workflowSignalsTable,
  workflowStepsTable,
  workflowTimersTable,
} from '../schema';

export const workflowTables = {
  runs: compileTable(workflowRunsTable),
  steps: compileTable(workflowStepsTable),
  signals: compileTable(workflowSignalsTable),
  timers: compileTable(workflowTimersTable),
  logs: compileTable(workflowLogsTable),
};

/** Idempotent PostgreSQL DDL creating all workflow tables and partial unique indexes. */
export const WORKFLOW_POSTGRES_DDL = `
CREATE TABLE IF NOT EXISTS mariachi_workflow_runs (
  id text PRIMARY KEY,
  workflow_name text NOT NULL,
  workflow_version integer NOT NULL DEFAULT 1,
  run_key text,
  idempotency_key text,
  scope_key text NOT NULL DEFAULT '-|-|-|-|-',
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  input jsonb NOT NULL DEFAULT 'null'::jsonb,
  output jsonb,
  error jsonb,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'sleeping', 'waiting', 'completed', 'failed', 'cancelled')),
  cancel_requested boolean NOT NULL DEFAULT false,
  cancel_reason text,
  trace_id text NOT NULL,
  next_eligible_at timestamptz NOT NULL DEFAULT now(),
  locked_by text,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mariachi_wf_runs_ready_idx
  ON mariachi_workflow_runs (state, next_eligible_at, created_at)
  WHERE state IN ('queued', 'running', 'sleeping', 'waiting');

CREATE INDEX IF NOT EXISTS mariachi_wf_runs_scope_idx
  ON mariachi_workflow_runs (scope_key, workflow_name, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS mariachi_wf_runs_live_key_uq
  ON mariachi_workflow_runs (scope_key, workflow_name, run_key)
  WHERE run_key IS NOT NULL AND state IN ('running', 'sleeping', 'waiting');

CREATE UNIQUE INDEX IF NOT EXISTS mariachi_wf_runs_idem_uq
  ON mariachi_workflow_runs (scope_key, workflow_name, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS mariachi_workflow_steps (
  run_id text NOT NULL REFERENCES mariachi_workflow_runs(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('step', 'sleep', 'signal', 'now', 'uuid')),
  attempt integer NOT NULL DEFAULT 1,
  max_attempts integer NOT NULL DEFAULT 1,
  state text NOT NULL CHECK (state IN ('running', 'retrying', 'waiting', 'completed', 'failed')),
  result jsonb,
  error jsonb,
  wake_at timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE IF NOT EXISTS mariachi_workflow_signals (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES mariachi_workflow_runs(id) ON DELETE CASCADE,
  name text NOT NULL,
  payload jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz,
  consumed_by_seq integer
);

CREATE INDEX IF NOT EXISTS mariachi_wf_signals_pending_idx
  ON mariachi_workflow_signals (run_id, name, received_at)
  WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS mariachi_workflow_timers (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES mariachi_workflow_runs(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('sleep', 'signal_timeout')),
  due_at timestamptz NOT NULL,
  fired_at timestamptz,
  UNIQUE (run_id, seq)
);

CREATE INDEX IF NOT EXISTS mariachi_wf_timers_due_idx
  ON mariachi_workflow_timers (due_at)
  WHERE fired_at IS NULL;

CREATE TABLE IF NOT EXISTS mariachi_workflow_logs (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES mariachi_workflow_runs(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  message text NOT NULL,
  fields jsonb,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mariachi_wf_logs_run_idx
  ON mariachi_workflow_logs (run_id, recorded_at);
`;

export interface PostgresWorkflowConfig extends Omit<WorkflowEngineConfig, 'adapter'> {
  /** Worker poll interval in ms. Default 250ms. */
  pollIntervalMs?: number;
  /** Lease duration in ms before an unrenewed claim expires. Default 30_000ms. */
  leaseMs?: number;
  /** Maximum runs executed concurrently by this worker. Default 8. */
  concurrency?: number;
  /** PostgreSQL LISTEN/NOTIFY channel name. Default "mariachi_workflows_wake". */
  notifyChannel?: string;
}

/** Minimal SQL executor shape compatible with DrizzleDb or custom Postgres adapters. */
export interface WorkflowSqlExecutor {
  execute: DrizzleDb['execute'];
}

const rowsOf = <T>(result: unknown): T[] =>
  Array.isArray(result) ? (result as T[]) : (((result as { rows?: T[] } | undefined)?.rows ?? []) as T[]);

// postgres.js / Drizzle already deserialize jsonb columns into JS values (including JSON strings).
const parseJson = <T = unknown>(v: unknown): T => v as T;
const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const toOptionalDate = (v: unknown): Date | null => (v == null ? null : toDate(v));
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

interface DbRunRow {
  id: string;
  workflow_name: string;
  workflow_version: number;
  run_key: string | null;
  idempotency_key: string | null;
  scope_key: string;
  scope: unknown;
  input: unknown;
  output: unknown;
  error: unknown;
  state: WorkflowRunState;
  cancel_requested: boolean;
  cancel_reason: string | null;
  trace_id: string;
  next_eligible_at: unknown;
  locked_by: string | null;
  locked_until: unknown;
  created_at: unknown;
  started_at: unknown;
  finished_at: unknown;
  updated_at: unknown;
}

interface DbStepRow {
  run_id: string;
  seq: number;
  name: string;
  kind: WorkflowStepKind;
  attempt: number;
  max_attempts: number;
  state: WorkflowStepState;
  result: unknown;
  error: unknown;
  wake_at: unknown;
  started_at: unknown;
  finished_at: unknown;
  updated_at: unknown;
}

interface DbSignalRow {
  id: string;
  run_id: string;
  name: string;
  payload: unknown;
  received_at: unknown;
  consumed_at: unknown;
  consumed_by_seq: number | null;
}

interface DbLogRow {
  id: string;
  run_id: string;
  seq: number;
  message: string;
  fields: unknown;
  recorded_at: unknown;
}

function mapRunRow(r: DbRunRow): WorkflowRunRecord {
  return {
    id: r.id,
    workflowName: r.workflow_name,
    workflowVersion: Number(r.workflow_version),
    key: r.run_key ?? null,
    idempotencyKey: r.idempotency_key ?? null,
    scope: normalizeScope(parseJson<WorkflowScope>(r.scope ?? {})),
    input: parseJson(r.input),
    output: r.output === undefined || r.output === null ? undefined : parseJson(r.output),
    error: r.error == null ? undefined : parseJson<WorkflowErrorInfo>(r.error),
    state: r.state,
    cancelReason: r.cancel_reason ?? null,
    traceId: r.trace_id,
    createdAt: toDate(r.created_at),
    startedAt: toOptionalDate(r.started_at),
    finishedAt: toOptionalDate(r.finished_at),
    updatedAt: toDate(r.updated_at),
  };
}

function mapStepRow(r: DbStepRow): WorkflowStepRecord {
  return {
    runId: r.run_id,
    seq: Number(r.seq),
    name: r.name,
    kind: r.kind,
    attempt: Number(r.attempt),
    maxAttempts: Number(r.max_attempts),
    state: r.state,
    result: r.result === undefined ? undefined : parseJson(r.result),
    error: r.error == null ? undefined : parseJson<WorkflowErrorInfo>(r.error),
    wakeAt: toOptionalDate(r.wake_at),
    startedAt: toDate(r.started_at),
    finishedAt: toOptionalDate(r.finished_at),
    updatedAt: toDate(r.updated_at),
  };
}

function mapSignalRow(r: DbSignalRow): WorkflowSignalRecord {
  return {
    id: r.id,
    runId: r.run_id,
    name: r.name,
    payload: parseJson(r.payload),
    receivedAt: toDate(r.received_at),
    consumedAt: toOptionalDate(r.consumed_at),
    consumedBySeq: r.consumed_by_seq == null ? null : Number(r.consumed_by_seq),
  };
}

function mapLogRow(r: DbLogRow): WorkflowLogRecord {
  return {
    id: r.id,
    runId: r.run_id,
    seq: Number(r.seq),
    message: r.message,
    fields: r.fields == null ? undefined : parseJson<Record<string, unknown>>(r.fields),
    recordedAt: toDate(r.recorded_at),
  };
}

function isUniqueViolation(err: unknown): boolean {
  let e = err as { code?: unknown; cause?: unknown } | null | undefined;
  for (let i = 0; e && i < 10; i++) {
    if (e.code === '23505') return true;
    e = e.cause as typeof e;
  }
  return false;
}

/**
 * Durable workflow engine backed by PostgreSQL:
 * - `FOR UPDATE SKIP LOCKED` run leasing with lease expiry recovery;
 * - unique partial index enforcing at most one live run per `(scope, workflow, key)`;
 * - durable timers (`mariachi_workflow_timers`), buffered signals (`mariachi_workflow_signals`),
 *   and transactional step commits;
 * - best-effort `pg_notify` wakeups so waiting workers pick up runs without waiting for a poll tick.
 */
export class PostgresWorkflowAdapter implements WorkflowBackend {
  readonly workerId = randomUUID();
  private readonly registry = new WorkflowRegistry();
  private readonly clock: WorkflowClock;
  private historySink?: WorkflowHistorySink;
  private readonly pollIntervalMs: number;
  private readonly leaseMs: number;
  private readonly concurrency: number;
  private readonly notifyChannel: string;
  private running = false;
  private draining = false;
  private timerHandle?: ReturnType<typeof setInterval>;
  private readonly inflight = new Set<Promise<void>>();

  constructor(
    private readonly db: DrizzleDb,
    private readonly config: PostgresWorkflowConfig,
    private readonly logger: Logger,
  ) {
    this.clock = config.clock ?? systemWorkflowClock;
    this.historySink = config.historySink;
    this.pollIntervalMs = config.pollIntervalMs ?? 250;
    this.leaseMs = config.leaseMs ?? 30_000;
    this.concurrency = Math.max(1, config.concurrency ?? 8);
    this.notifyChannel = config.notifyChannel ?? 'mariachi_workflows_wake';
  }

  /** Ensures the Postgres workflow tables and indexes exist (useful in tests and bootstrapping). */
  async ensureSchema(): Promise<void> {
    const statements = WORKFLOW_POSTGRES_DDL.split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      await this.db.execute(sql.raw(stmt));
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

  private async notifyWake(runId: string): Promise<void> {
    try {
      await this.db.execute(sql`SELECT pg_notify(${this.notifyChannel}, ${runId})`);
    } catch {
      // Best-effort wakeup; polling covers environments without NOTIFY support.
    }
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
    const now = this.clock.now();
    const runId = newWorkflowRunId(now.getTime());
    const traceId = options.traceId ?? randomUUID().replace(/-/g, '');
    const key = options.key ?? null;
    const idem = options.idempotencyKey ?? null;

    if (idem) {
      const existingRows = rowsOf<{ id: string; state: WorkflowRunState }>(
        await this.db.execute(sql`
          SELECT id, state FROM mariachi_workflow_runs
          WHERE scope_key = ${sk} AND workflow_name = ${def.name} AND idempotency_key = ${idem}
          LIMIT 1
        `),
      );
      if (existingRows.length > 0) {
        return { runId: existingRows[0].id, deduped: true, state: existingRows[0].state };
      }
    }

    try {
      await this.db.execute(sql`
        INSERT INTO mariachi_workflow_runs (
          id, workflow_name, workflow_version, run_key, idempotency_key,
          scope_key, scope, input, state, cancel_requested, trace_id,
          next_eligible_at, created_at, updated_at
        ) VALUES (
          ${runId}, ${def.name}, ${def.version}, ${key}, ${idem},
          ${sk}, ${JSON.stringify(scope)}::jsonb, ${JSON.stringify(parsed.data ?? null)}::jsonb,
          'queued', false, ${traceId},
          ${iso(now)}::timestamptz, ${iso(now)}::timestamptz, ${iso(now)}::timestamptz
        )
      `);
    } catch (err) {
      if (idem && isUniqueViolation(err)) {
        const existingRows = rowsOf<{ id: string; state: WorkflowRunState }>(
          await this.db.execute(sql`
            SELECT id, state FROM mariachi_workflow_runs
            WHERE scope_key = ${sk} AND workflow_name = ${def.name} AND idempotency_key = ${idem}
            LIMIT 1
          `),
        );
        if (existingRows.length > 0) {
          return { runId: existingRows[0].id, deduped: true, state: existingRows[0].state };
        }
      }
      throw err;
    }

    const record: WorkflowRunRecord = {
      id: runId,
      workflowName: def.name,
      workflowVersion: def.version,
      key,
      idempotencyKey: idem,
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
    await this.emit({ type: 'run.created', run: record, at: now });
    await this.notifyWake(runId);
    this.scheduleKick();
    return { runId, deduped: false, state: 'queued' };
  }

  async signal(runId: string, name: string, payload?: unknown, scope?: WorkflowScope): Promise<void> {
    const existing = await this.get(runId, scope);
    if (!existing) {
      throw new WorkflowsError('workflows/not-found', `Workflow run "${runId}" not found`);
    }
    if (existing.state === 'completed' || existing.state === 'failed' || existing.state === 'cancelled') {
      return;
    }

    const now = this.clock.now();
    const signalId = newRecordId('wfs', now.getTime());
    const normalizedPayload = payload === undefined ? null : payload;

    await this.db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO mariachi_workflow_signals (id, run_id, name, payload, received_at)
        VALUES (${signalId}, ${runId}, ${name}, ${JSON.stringify(normalizedPayload)}::jsonb, ${iso(now)}::timestamptz)
      `);
      await tx.execute(sql`
        UPDATE mariachi_workflow_runs
        SET next_eligible_at = LEAST(next_eligible_at, ${iso(now)}::timestamptz), updated_at = ${iso(now)}::timestamptz
        WHERE id = ${runId} AND state = 'waiting'
      `);
    });

    await this.emit({
      type: 'signal.received',
      runId,
      workflowName: existing.workflowName,
      signalId,
      name,
      payload: normalizedPayload,
      traceId: existing.traceId,
      scope: existing.scope,
      at: now,
    });
    await this.notifyWake(runId);
    this.scheduleKick();
  }

  async cancel(runId: string, reason?: string, scope?: WorkflowScope): Promise<boolean> {
    const existing = await this.get(runId, scope);
    if (!existing) return false;
    if (existing.state === 'completed' || existing.state === 'failed' || existing.state === 'cancelled') {
      return false;
    }

    const now = this.clock.now();
    const cancelReason = reason ?? null;

    if (existing.state === 'queued') {
      const updated = rowsOf<{ id: string }>(
        await this.db.execute(sql`
          UPDATE mariachi_workflow_runs
          SET state = 'cancelled', cancel_requested = true, cancel_reason = ${cancelReason},
              finished_at = ${iso(now)}::timestamptz, updated_at = ${iso(now)}::timestamptz, locked_by = NULL, locked_until = NULL
          WHERE id = ${runId} AND state = 'queued'
          RETURNING id
        `),
      );
      if (updated.length > 0) {
        await this.emit({
          type: 'run.state_changed',
          runId,
          workflowName: existing.workflowName,
          from: 'queued',
          to: 'cancelled',
          traceId: existing.traceId,
          scope: existing.scope,
          at: now,
        });
        await this.emit({
          type: 'run.cancelled',
          runId,
          workflowName: existing.workflowName,
          reason: cancelReason,
          traceId: existing.traceId,
          scope: existing.scope,
          at: now,
        });
        await this.notifyWake(runId);
        return true;
      }
    }

    await this.db.execute(sql`
      UPDATE mariachi_workflow_runs
      SET cancel_requested = true, cancel_reason = ${cancelReason},
          next_eligible_at = LEAST(next_eligible_at, ${iso(now)}::timestamptz), updated_at = ${iso(now)}::timestamptz
      WHERE id = ${runId} AND state NOT IN ('completed', 'failed', 'cancelled')
    `);
    await this.notifyWake(runId);
    this.scheduleKick();
    return true;
  }

  async get(runId: string, scope?: WorkflowScope): Promise<WorkflowRunRecord | null> {
    const runRows = rowsOf<DbRunRow>(
      await this.db.execute(sql`SELECT * FROM mariachi_workflow_runs WHERE id = ${runId} LIMIT 1`),
    );
    if (runRows.length === 0) return null;
    const run = mapRunRow(runRows[0]);
    if (!matchesScope(run.scope, scope)) return null;

    const [stepRows, signalRows, logRows] = await Promise.all([
      this.db.execute(sql`SELECT * FROM mariachi_workflow_steps WHERE run_id = ${runId} ORDER BY seq ASC`),
      this.db.execute(sql`SELECT * FROM mariachi_workflow_signals WHERE run_id = ${runId} ORDER BY received_at ASC`),
      this.db.execute(sql`SELECT * FROM mariachi_workflow_logs WHERE run_id = ${runId} ORDER BY recorded_at ASC`),
    ]);
    run.steps = rowsOf<DbStepRow>(stepRows).map(mapStepRow);
    run.signals = rowsOf<DbSignalRow>(signalRows).map(mapSignalRow);
    run.logs = rowsOf<DbLogRow>(logRows).map(mapLogRow);
    return run;
  }

  async list(filter: WorkflowListFilter = {}): Promise<WorkflowRunRecord[]> {
    const runRows = rowsOf<DbRunRow>(
      await this.db.execute(sql`SELECT * FROM mariachi_workflow_runs ORDER BY created_at DESC, id DESC`),
    );
    const states = filter.state ? (Array.isArray(filter.state) ? filter.state : [filter.state]) : null;
    const filtered: WorkflowRunRecord[] = [];
    for (const row of runRows) {
      const run = mapRunRow(row);
      if (!matchesScope(run.scope, filter.scope)) continue;
      if (filter.workflowName && run.workflowName !== filter.workflowName) continue;
      if (filter.key !== undefined && run.key !== filter.key) continue;
      if (states && !states.includes(run.state)) continue;
      filtered.push(run);
    }
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? filtered.length;
    return filtered.slice(offset, offset + limit);
  }

  async connect(): Promise<void> {}

  async disconnect(): Promise<void> {
    await this.stopWorker();
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.db.execute(sql`SELECT 1`);
      return true;
    } catch {
      return false;
    }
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

  /** Claims and executes available eligible runs up to concurrency. */
  async tick(): Promise<number> {
    if (this.draining) return 0;
    let started = 0;

    while (this.inflight.size < this.concurrency) {
      const claimed = await this.claimOne();
      if (!claimed) break;
      started++;
      const task = this.executeClaimed(claimed)
        .catch((err) => {
          this.logger.error({ runId: claimed.id, error: (err as Error).message }, 'postgres workflow turn failed');
        })
        .finally(() => {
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

  private async claimOne(): Promise<DbRunRow | null> {
    const now = this.clock.now();
    const leaseUntil = new Date(now.getTime() + this.leaseMs);
    const registered = this.registry.listDefinitions();
    if (registered.length === 0) return null;

    const nowIso = now.toISOString();
    const leaseUntilIso = leaseUntil.toISOString();

    // Claim one eligible run using FOR UPDATE SKIP LOCKED while respecting live-key uniqueness.
    try {
      const claimed = await this.db.transaction(async (tx) => {
        const candidates = rowsOf<DbRunRow>(
          await tx.execute(sql`
            SELECT r.*
            FROM mariachi_workflow_runs r
            WHERE (
              (
                r.state = 'queued'
                AND r.next_eligible_at <= ${nowIso}::timestamptz
                AND (
                  r.run_key IS NULL
                  OR NOT EXISTS (
                    SELECT 1 FROM mariachi_workflow_runs live
                    WHERE live.scope_key = r.scope_key
                      AND live.workflow_name = r.workflow_name
                      AND live.run_key = r.run_key
                      AND live.id <> r.id
                      AND (
                        live.state IN ('running', 'sleeping', 'waiting')
                        OR (
                          live.state = 'queued'
                          AND (
                            live.created_at < r.created_at
                            OR (live.created_at = r.created_at AND live.id < r.id)
                          )
                        )
                      )
                  )
                )
              )
              OR (
                r.state = 'running'
                AND (r.locked_until IS NULL OR r.locked_until <= ${nowIso}::timestamptz)
                AND r.next_eligible_at <= ${nowIso}::timestamptz
              )
              OR (
                r.state = 'sleeping'
                AND (r.cancel_requested = true OR r.next_eligible_at <= ${nowIso}::timestamptz)
              )
              OR (
                r.state = 'waiting'
                AND (
                  r.cancel_requested = true
                  OR EXISTS (
                    SELECT 1 FROM mariachi_workflow_steps ws
                    JOIN mariachi_workflow_signals sig
                      ON sig.run_id = r.id AND sig.name = ws.name AND sig.consumed_at IS NULL
                    WHERE ws.run_id = r.id AND ws.kind = 'signal' AND ws.state = 'waiting'
                  )
                  OR EXISTS (
                    SELECT 1 FROM mariachi_workflow_steps ws
                    WHERE ws.run_id = r.id AND ws.kind = 'signal' AND ws.state = 'waiting'
                      AND ws.wake_at IS NOT NULL AND ws.wake_at <= ${nowIso}::timestamptz
                  )
                )
              )
            )
            AND (r.locked_until IS NULL OR r.locked_until <= ${nowIso}::timestamptz)
            ORDER BY r.created_at ASC, r.id ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
          `),
        );

        if (candidates.length === 0) return null;
        const row = candidates[0];
        if (!this.registry.get(row.workflow_name, Number(row.workflow_version))) {
          return null;
        }

        await tx.execute(sql`
          UPDATE mariachi_workflow_runs
          SET state = 'running',
              started_at = COALESCE(started_at, ${nowIso}::timestamptz),
              locked_by = ${this.workerId},
              locked_until = ${leaseUntilIso}::timestamptz,
              updated_at = ${nowIso}::timestamptz
          WHERE id = ${row.id}
        `);

        return row;
      });
      return claimed;
    } catch (err) {
      if (isUniqueViolation(err)) {
        // Another worker concurrently activated a run for the same key; rollback cleanly and skip.
        return null;
      }
      throw err;
    }
  }

  private async executeClaimed(previousRow: DbRunRow): Promise<void> {
    const now = this.clock.now();
    const run = mapRunRow(previousRow);
    const def = this.registry.require(run.workflowName, run.workflowVersion);

    if (previousRow.state === 'queued') {
      await this.emit({
        type: 'run.state_changed',
        runId: run.id,
        workflowName: run.workflowName,
        from: 'queued',
        to: 'running',
        traceId: run.traceId,
        scope: run.scope,
        at: now,
      });
      await this.emit({
        type: 'run.started',
        runId: run.id,
        workflowName: run.workflowName,
        workflowVersion: run.workflowVersion,
        traceId: run.traceId,
        scope: run.scope,
        at: now,
      });
    } else if (previousRow.state === 'sleeping' || previousRow.state === 'waiting') {
      // Mark due timers as fired
      const firedTimers = rowsOf<{ seq: number; name: string; kind: 'sleep' | 'signal_timeout' }>(
        await this.db.execute(sql`
          UPDATE mariachi_workflow_timers
          SET fired_at = ${iso(now)}::timestamptz
          WHERE run_id = ${run.id} AND fired_at IS NULL AND due_at <= ${iso(now)}::timestamptz
          RETURNING seq, name, kind
        `),
      );
      for (const t of firedTimers) {
        await this.emit({
          type: 'timer.fired',
          runId: run.id,
          workflowName: run.workflowName,
          seq: Number(t.seq),
          name: t.name,
          kind: t.kind,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
      }
      await this.emit({
        type: 'run.state_changed',
        runId: run.id,
        workflowName: run.workflowName,
        from: previousRow.state,
        to: 'running',
        traceId: run.traceId,
        scope: run.scope,
        at: now,
      });
    }

    const [stepRows, signalRows] = await Promise.all([
      this.db.execute(sql`SELECT * FROM mariachi_workflow_steps WHERE run_id = ${run.id} ORDER BY seq ASC`),
      this.db.execute(sql`SELECT * FROM mariachi_workflow_signals WHERE run_id = ${run.id} ORDER BY received_at ASC`),
    ]);

    const journal = rowsOf<DbStepRow>(stepRows).map(mapStepRow);
    const signals = rowsOf<DbSignalRow>(signalRows).map(mapSignalRow);

    const outcome = await replayWorkflowOnce({
      definition: def,
      run: {
        id: run.id,
        workflowName: run.workflowName,
        workflowVersion: run.workflowVersion,
        key: run.key,
        scope: run.scope,
        input: run.input,
        traceId: run.traceId,
        cancelRequested: Boolean(previousRow.cancel_requested),
        cancelReason: run.cancelReason,
      },
      journal,
      signals,
      now,
      logger: this.logger,
      defaultStepRetry: this.config.defaultStepRetry,
      onStepStart: async ({ seq, name, attempt, maxAttempts }) => {
        await this.db.execute(sql`
          INSERT INTO mariachi_workflow_steps (
            run_id, seq, name, kind, attempt, max_attempts, state, started_at, updated_at
          ) VALUES (
            ${run.id}, ${seq}, ${name}, 'step', ${attempt}, ${maxAttempts}, 'running', ${iso(now)}::timestamptz, ${iso(now)}::timestamptz
          )
          ON CONFLICT (run_id, seq) DO UPDATE SET
            attempt = EXCLUDED.attempt,
            max_attempts = EXCLUDED.max_attempts,
            state = 'running',
            updated_at = EXCLUDED.updated_at
        `);
        await this.emit({
          type: 'step.started',
          runId: run.id,
          workflowName: run.workflowName,
          seq,
          name,
          kind: 'step',
          attempt,
          maxAttempts,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
      },
    });

    const upsertStep = async (tx: WorkflowSqlExecutor, entry: WorkflowStepRecord) => {
      await tx.execute(sql`
        INSERT INTO mariachi_workflow_steps (
          run_id, seq, name, kind, attempt, max_attempts, state, result, error, wake_at, started_at, finished_at, updated_at
        ) VALUES (
          ${entry.runId}, ${entry.seq}, ${entry.name}, ${entry.kind}, ${entry.attempt}, ${entry.maxAttempts},
          ${entry.state},
          ${entry.result === undefined ? null : JSON.stringify(entry.result)}::jsonb,
          ${entry.error === undefined ? null : JSON.stringify(entry.error)}::jsonb,
          ${iso(entry.wakeAt)}::timestamptz, ${iso(entry.startedAt)}::timestamptz, ${iso(entry.finishedAt)}::timestamptz, ${iso(entry.updatedAt)}::timestamptz
        )
        ON CONFLICT (run_id, seq) DO UPDATE SET
          attempt = EXCLUDED.attempt,
          max_attempts = EXCLUDED.max_attempts,
          state = EXCLUDED.state,
          result = EXCLUDED.result,
          error = EXCLUDED.error,
          wake_at = EXCLUDED.wake_at,
          finished_at = EXCLUDED.finished_at,
          updated_at = EXCLUDED.updated_at
      `);
    };

    const nextState: WorkflowRunState =
      outcome.kind === 'step_completed' || outcome.kind === 'step_failed'
        ? 'running'
        : outcome.kind === 'step_retrying' || outcome.kind === 'sleep'
          ? 'sleeping'
          : outcome.kind === 'wait_signal'
            ? 'waiting'
            : outcome.kind === 'completed'
              ? 'completed'
              : outcome.kind === 'failed'
                ? 'failed'
                : 'cancelled';

    await this.db.transaction(async (tx) => {
      for (const entry of outcome.inlineEntries) {
        await upsertStep(tx, entry);
      }

      for (const consumed of outcome.consumedSignals) {
        await tx.execute(sql`
          UPDATE mariachi_workflow_signals
          SET consumed_at = ${iso(now)}::timestamptz, consumed_by_seq = ${consumed.seq}
          WHERE id = ${consumed.signalId} AND consumed_at IS NULL
        `);
      }

      for (const log of outcome.logs) {
        await tx.execute(sql`
          INSERT INTO mariachi_workflow_logs (id, run_id, seq, message, fields, recorded_at)
          VALUES (${log.id}, ${log.runId}, ${log.seq}, ${log.message}, ${log.fields ? JSON.stringify(log.fields) : null}::jsonb, ${iso(log.recordedAt)}::timestamptz)
        `);
      }

      if (
        outcome.kind === 'step_completed' ||
        outcome.kind === 'step_retrying' ||
        outcome.kind === 'step_failed' ||
        outcome.kind === 'sleep' ||
        outcome.kind === 'wait_signal'
      ) {
        await upsertStep(tx, outcome.entry);
      }

      if (outcome.kind === 'sleep') {
        await tx.execute(sql`
          INSERT INTO mariachi_workflow_timers (id, run_id, seq, name, kind, due_at)
          VALUES (${newRecordId('wft', now.getTime())}, ${run.id}, ${outcome.entry.seq}, ${outcome.entry.name}, 'sleep', ${iso(outcome.wakeAt)}::timestamptz)
          ON CONFLICT (run_id, seq) DO UPDATE SET due_at = EXCLUDED.due_at, fired_at = NULL
        `);
      } else if (outcome.kind === 'wait_signal' && outcome.timeoutAt) {
        await tx.execute(sql`
          INSERT INTO mariachi_workflow_timers (id, run_id, seq, name, kind, due_at)
          VALUES (${newRecordId('wft', now.getTime())}, ${run.id}, ${outcome.entry.seq}, ${outcome.entry.name}, 'signal_timeout', ${iso(outcome.timeoutAt)}::timestamptz)
          ON CONFLICT (run_id, seq) DO UPDATE SET due_at = EXCLUDED.due_at, fired_at = NULL
        `);
      }

      const nextEligibleAt =
        outcome.kind === 'step_retrying'
          ? outcome.nextAttemptAt
          : outcome.kind === 'sleep'
            ? outcome.wakeAt
            : outcome.kind === 'wait_signal' && outcome.timeoutAt
              ? outcome.timeoutAt
              : now;

      const finishedAt =
        nextState === 'completed' || nextState === 'failed' || nextState === 'cancelled' ? now : null;
      const outputJson = outcome.kind === 'completed' ? JSON.stringify(outcome.output ?? null) : null;
      const errorJson = outcome.kind === 'failed' ? JSON.stringify(outcome.error) : null;
      const cancelReason = outcome.kind === 'cancelled' ? outcome.reason : run.cancelReason ?? null;

      await tx.execute(sql`
        UPDATE mariachi_workflow_runs
        SET state = ${nextState},
            output = COALESCE(${outputJson}::jsonb, output),
            error = COALESCE(${errorJson}::jsonb, error),
            cancel_reason = ${cancelReason},
            next_eligible_at = ${iso(nextEligibleAt)}::timestamptz,
            finished_at = COALESCE(${iso(finishedAt)}::timestamptz, finished_at),
            locked_by = NULL,
            locked_until = NULL,
            updated_at = ${iso(now)}::timestamptz
        WHERE id = ${run.id}
      `);
    });

    // Emit history events after the Postgres transaction commits.
    for (const entry of outcome.inlineEntries) {
      if ((entry.kind === 'sleep' || entry.kind === 'signal') && entry.state === 'completed') {
        await this.emit({
          type: 'step.completed',
          runId: run.id,
          workflowName: run.workflowName,
          seq: entry.seq,
          name: entry.name,
          kind: entry.kind,
          attempt: 1,
          result: entry.result ?? null,
          durationMs: 0,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
      }
    }

    for (const consumed of outcome.consumedSignals) {
      await this.emit({
        type: 'signal.consumed',
        runId: run.id,
        workflowName: run.workflowName,
        signalId: consumed.signalId,
        seq: consumed.seq,
        name: consumed.name,
        traceId: run.traceId,
        scope: run.scope,
        at: now,
      });
    }

    for (const log of outcome.logs) {
      await this.emit({
        type: 'log.recorded',
        runId: run.id,
        workflowName: run.workflowName,
        seq: log.seq,
        message: log.message,
        fields: log.fields,
        traceId: run.traceId,
        scope: run.scope,
        at: log.recordedAt,
      });
    }

    if (nextState !== 'running') {
      await this.emit({
        type: 'run.state_changed',
        runId: run.id,
        workflowName: run.workflowName,
        from: 'running',
        to: nextState,
        traceId: run.traceId,
        scope: run.scope,
        at: now,
      });
    }

    switch (outcome.kind) {
      case 'step_completed':
        await this.emit({
          type: 'step.completed',
          runId: run.id,
          workflowName: run.workflowName,
          seq: outcome.entry.seq,
          name: outcome.entry.name,
          kind: 'step',
          attempt: outcome.entry.attempt,
          result: outcome.entry.result,
          durationMs: outcome.durationMs,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
        await this.notifyWake(run.id);
        break;
      case 'step_retrying':
        await this.emit({
          type: 'step.retrying',
          runId: run.id,
          workflowName: run.workflowName,
          seq: outcome.entry.seq,
          name: outcome.entry.name,
          attempt: outcome.entry.attempt,
          maxAttempts: outcome.entry.maxAttempts,
          nextAttemptAt: outcome.nextAttemptAt,
          error: outcome.error,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
        break;
      case 'step_failed':
        await this.emit({
          type: 'step.failed',
          runId: run.id,
          workflowName: run.workflowName,
          seq: outcome.entry.seq,
          name: outcome.entry.name,
          attempt: outcome.entry.attempt,
          error: outcome.error,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
        await this.notifyWake(run.id);
        break;
      case 'sleep':
        await this.emit({
          type: 'timer.scheduled',
          runId: run.id,
          workflowName: run.workflowName,
          seq: outcome.entry.seq,
          name: outcome.entry.name,
          kind: 'sleep',
          dueAt: outcome.wakeAt,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
        break;
      case 'wait_signal':
        if (outcome.timeoutAt) {
          await this.emit({
            type: 'timer.scheduled',
            runId: run.id,
            workflowName: run.workflowName,
            seq: outcome.entry.seq,
            name: outcome.entry.name,
            kind: 'signal_timeout',
            dueAt: outcome.timeoutAt,
            traceId: run.traceId,
            scope: run.scope,
            at: now,
          });
        }
        break;
      case 'completed':
        await this.emit({
          type: 'run.completed',
          runId: run.id,
          workflowName: run.workflowName,
          output: outcome.output,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
        if (run.key) await this.notifyWake(run.id);
        break;
      case 'failed':
        await this.emit({
          type: 'run.failed',
          runId: run.id,
          workflowName: run.workflowName,
          error: outcome.error,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
        if (run.key) await this.notifyWake(run.id);
        break;
      case 'cancelled':
        await this.emit({
          type: 'run.cancelled',
          runId: run.id,
          workflowName: run.workflowName,
          reason: outcome.reason,
          traceId: run.traceId,
          scope: run.scope,
          at: now,
        });
        if (run.key) await this.notifyWake(run.id);
        break;
    }
  }
}

export function createPostgresWorkflowEngine(
  db: DrizzleDb,
  config: PostgresWorkflowConfig,
  logger: Logger,
): PostgresWorkflowAdapter {
  return new PostgresWorkflowAdapter(db, config, logger);
}
