import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEntraIdentityClient, createEntraSubscriptions } from './index';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let entra: ReturnType<typeof make>;
const make = () => ({ users: createEntraIdentityClient({ tenantId: 'tenant', clientId: 'c', clientSecret: 's' }, { fetch: provider.fetch }), subscriptions: createEntraSubscriptions({ tenantId: 'tenant', clientId: 'c', clientSecret: 's', webhookClientState: 'w' }, { fetch: provider.fetch }) });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  entra = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => entra.users.deleteUser(id)],
  [(id) => entra.subscriptions.renew(ctx, { subscriptionId: id })],
  [(id) => entra.subscriptions.delete(ctx, id)],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });

  it('getUser has no user for an empty id, refuses "." and "..", and keeps a slash inside the id', async () => {
    expect(await entra.users.getUser('')).toBeNull();
    await assertPathId(provider, (id) => entra.users.getUser(id || '.'));
  });
});
