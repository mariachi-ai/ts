import { column, defineTable, index } from '@mariachi/database';

/**
 * Workflow runs table for `@mariachi/workflows/postgres`.
 * Live states are `running`, `sleeping`, `waiting`; queued runs wait behind any active run
 * sharing `(scope_key, workflow_name, run_key)`.
 */
export const workflowRunsTable = defineTable(
  'mariachi_workflow_runs',
  {
    id: column.text().notNull(),
    workflowName: column.text().notNull(),
    workflowVersion: column.integer().notNull().default(1),
    runKey: column.text(),
    idempotencyKey: column.text(),
    scopeKey: column.text().notNull().default('-|-|-|-|-'),
    scope: column.json().notNull(),
    input: column.json().notNull(),
    output: column.json(),
    error: column.json(),
    state: column.text().notNull().default('queued'),
    cancelRequested: column.boolean().notNull().default(false),
    cancelReason: column.text(),
    traceId: column.text().notNull(),
    nextEligibleAt: column.timestamp().notNull().defaultNow(),
    lockedBy: column.text(),
    lockedUntil: column.timestamp(),
    createdAt: column.timestamp().notNull().defaultNow(),
    startedAt: column.timestamp(),
    finishedAt: column.timestamp(),
    updatedAt: column.timestamp().notNull().defaultNow(),
  },
  {
    primaryKey: ['id'],
    tenantColumn: false,
    softDeleteColumn: false,
    indexes: [
      index('mariachi_wf_runs_ready_idx')
        .on('state', 'nextEligibleAt', 'createdAt')
        .where("state IN ('queued', 'running', 'sleeping', 'waiting')"),
      index('mariachi_wf_runs_scope_idx').on('scopeKey', 'workflowName', 'createdAt'),
      index('mariachi_wf_runs_live_key_uq')
        .on('scopeKey', 'workflowName', 'runKey')
        .unique()
        .where("run_key IS NOT NULL AND state IN ('running', 'sleeping', 'waiting')"),
      index('mariachi_wf_runs_idem_uq')
        .on('scopeKey', 'workflowName', 'idempotencyKey')
        .unique()
        .where('idempotency_key IS NOT NULL'),
    ],
  },
);

/** Recorded step, sleep, signal, now, and uuid journal entries per run. */
export const workflowStepsTable = defineTable(
  'mariachi_workflow_steps',
  {
    runId: column.text().notNull(),
    seq: column.integer().notNull(),
    name: column.text().notNull(),
    kind: column.text().notNull(),
    attempt: column.integer().notNull().default(1),
    maxAttempts: column.integer().notNull().default(1),
    state: column.text().notNull(),
    result: column.json(),
    error: column.json(),
    wakeAt: column.timestamp(),
    startedAt: column.timestamp().notNull().defaultNow(),
    finishedAt: column.timestamp(),
    updatedAt: column.timestamp().notNull().defaultNow(),
  },
  {
    primaryKey: ['runId', 'seq'],
    tenantColumn: false,
    softDeleteColumn: false,
    indexes: [index('mariachi_wf_steps_run_idx').on('runId', 'seq')],
  },
);

/** External signals delivered to a run (buffered if delivered before `waitForSignal`). */
export const workflowSignalsTable = defineTable(
  'mariachi_workflow_signals',
  {
    id: column.text().notNull(),
    runId: column.text().notNull(),
    name: column.text().notNull(),
    payload: column.json(),
    receivedAt: column.timestamp().notNull().defaultNow(),
    consumedAt: column.timestamp(),
    consumedBySeq: column.integer(),
  },
  {
    primaryKey: ['id'],
    tenantColumn: false,
    softDeleteColumn: false,
    indexes: [
      index('mariachi_wf_signals_pending_idx').on('runId', 'name', 'receivedAt').where('consumed_at IS NULL'),
    ],
  },
);

/** Durable timers for `sleep` and `waitForSignal` timeouts. */
export const workflowTimersTable = defineTable(
  'mariachi_workflow_timers',
  {
    id: column.text().notNull(),
    runId: column.text().notNull(),
    seq: column.integer().notNull(),
    name: column.text().notNull(),
    kind: column.text().notNull(),
    dueAt: column.timestamp().notNull(),
    firedAt: column.timestamp(),
  },
  {
    primaryKey: ['id'],
    tenantColumn: false,
    softDeleteColumn: false,
    indexes: [
      index('mariachi_wf_timers_due_idx').on('dueAt').where('fired_at IS NULL'),
      index('mariachi_wf_timers_run_seq_uq').on('runId', 'seq').unique(),
    ],
  },
);

/** Durable logs emitted via `ctx.log()`. */
export const workflowLogsTable = defineTable(
  'mariachi_workflow_logs',
  {
    id: column.text().notNull(),
    runId: column.text().notNull(),
    seq: column.integer().notNull(),
    message: column.text().notNull(),
    fields: column.json(),
    recordedAt: column.timestamp().notNull().defaultNow(),
  },
  {
    primaryKey: ['id'],
    tenantColumn: false,
    softDeleteColumn: false,
    indexes: [index('mariachi_wf_logs_run_idx').on('runId', 'recordedAt')],
  },
);
