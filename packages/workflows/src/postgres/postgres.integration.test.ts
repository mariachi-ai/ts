import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { Logger } from '@mariachi/core';
import { createPostgresDatabase, type PostgresDatabase } from '@mariachi/database-postgres';
import { startPostgres, stopAll } from '../../../../test/setup';
import type { WorkflowHistoryEvent } from '../index';
import { createControllableClock, runWorkflowConformanceSuite } from '../conformance/index';
import { createPostgresWorkflowEngine } from './index';

const logger: Logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };

let database: PostgresDatabase;

describe('@mariachi/workflows/postgres integration (real Postgres)', () => {
  beforeAll(async () => {
    const url = process.env.WORKFLOWS_TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? (await startPostgres());
    database = createPostgresDatabase({ url });
    await database.connect();
    const bootstrap = createPostgresWorkflowEngine(database.db, {}, logger);
    await bootstrap.ensureSchema();
  }, 180_000);

  afterAll(async () => {
    await database?.disconnect();
    await stopAll();
  });

  runWorkflowConformanceSuite(
    'postgres',
    async () => {
      await database.db.execute(sql`TRUNCATE mariachi_workflow_runs CASCADE`);
      const clock = createControllableClock();
      const events: WorkflowHistoryEvent[] = [];
      const backend = createPostgresWorkflowEngine(
        database.db,
        {
          clock,
          pollIntervalMs: 15,
          leaseMs: 5_000,
          historySink: { record: (e) => { events.push(e); } },
        },
        logger,
      );

      return {
        backend,
        clock,
        events,
        tick: async () => {
          await backend.tick();
        },
        restartWorker: async () => {
          await backend.stopWorker();
          await backend.startWorker();
        },
        cleanup: async () => {
          await backend.disconnect();
        },
      };
    },
    { describe, it, expect } as never,
  );
});
