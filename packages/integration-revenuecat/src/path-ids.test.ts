import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createRevenueCat } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let revenuecat: ReturnType<typeof make>;
const make = () => createRevenueCat({ secretKey: 's', projectId: 'p' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  revenuecat = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => revenuecat.customers.get(ctx, id)],
  [(id) => revenuecat.customers.delete(ctx, id)],
  [(id) => revenuecat.customers.grantEntitlement(ctx, { customerId: id, entitlementId: 'pro', expiresAt: new Date(Date.now() + 86_400_000) })],
  [(id) => revenuecat.customers.revokeGrantedEntitlement(ctx, { customerId: id, entitlementId: 'pro' })],
  [(id) => revenuecat.subscriptions.list(ctx, { customerId: id })],
  [(id) => revenuecat.purchases.list(ctx, { customerId: id })],
  [(id) => revenuecat.activeEntitlements.list(ctx, { customerId: id })],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
