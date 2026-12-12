import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createPipedrive } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let pipedrive: ReturnType<typeof make>;
const make = () => createPipedrive({ apiToken: 't', companyDomain: 'acme' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  pipedrive = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => pipedrive.persons.get(ctx, id as never), 'refused'],
  [(id) => pipedrive.persons.update(ctx, { id: id as never, name: 'Ada' }), 'refused'],
  [(id) => pipedrive.organizations.get(ctx, id as never), 'refused'],
  [(id) => pipedrive.deals.get(ctx, id as never), 'refused'],
  [(id) => pipedrive.deals.update(ctx, { id: id as never, title: 'a' }), 'refused'],
  [(id) => pipedrive.webhooks.delete(ctx, id as never), 'refused'],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
