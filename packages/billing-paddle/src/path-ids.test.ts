import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createPaddle } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let paddle: ReturnType<typeof make>;
const make = () => createPaddle({ apiKey: 'pdl_sdbx_apikey_01abc_secret' } as never, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  paddle = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => paddle.customers.get(ctx, id)],
  [(id) => paddle.customers.update(ctx, id, { name: 'Ada' })],
  [(id) => paddle.customers.creditBalances(ctx, id)],
  [(id) => paddle.subscriptions.get(ctx, id)],
  [(id) => paddle.subscriptions.cancel(ctx, id, {})],
  [(id) => paddle.transactions.get(ctx, id)],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
