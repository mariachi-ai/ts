import { afterAll, beforeAll } from 'vitest';
import { applySchema, createPostgresDatabase, type PostgresDatabase } from '@mariachi/database-postgres';
import { startPostgres, stopAll } from '../../../../test/setup';
import { authUserEventsTable, authUsersTable } from '../schema/index';
import { authUserStoreContract } from '../test/contract';
import { DrizzleAuthUserStore } from './store';

let database: PostgresDatabase;

beforeAll(async () => {
  database = createPostgresDatabase({ url: await startPostgres() });
  await database.connect();
  await applySchema(database.db, [authUsersTable, authUserEventsTable]);
}, 180_000);

afterAll(async () => {
  await database?.disconnect();
  await stopAll();
});

authUserStoreContract('postgres', () => new DrizzleAuthUserStore(database.db));
