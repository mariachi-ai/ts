import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createPayPal } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let paypal: ReturnType<typeof make>;
const make = () => createPayPal({ clientId: 'c', clientSecret: 's', environment: 'sandbox' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  paypal = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => paypal.orders.get(ctx, id)],
  [(id) => paypal.orders.capture(ctx, { orderId: id })],
  [(id) => paypal.captures.get(ctx, id)],
  [(id) => paypal.captures.refund(ctx, { captureId: id, idempotencyKey: 'k' })],
  [(id) => paypal.refunds.get(ctx, id)],
  [(id) => paypal.plans.get(ctx, id)],
  [(id) => paypal.subscriptions.get(ctx, id)],
  [(id) => paypal.subscriptions.cancel(ctx, { subscriptionId: id, reason: 'r' })],
  [(id) => paypal.subscriptions.suspend(ctx, { subscriptionId: id, reason: 'r' })],
  [(id) => paypal.subscriptions.activate(ctx, { subscriptionId: id, reason: 'r' })],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
