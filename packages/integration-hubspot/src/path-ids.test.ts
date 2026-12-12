import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createHubSpot } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let hubspot: ReturnType<typeof make>;
const make = () => createHubSpot({ accessToken: 't' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  hubspot = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => hubspot.contacts.get(ctx, { id })],
  [(id) => hubspot.contacts.update(ctx, { id, properties: { a: 'b' } })],
  [(id) => hubspot.associations.create(ctx, { from: { type: 'contact', id }, to: { type: 'deal', id: '1' } })],
  [(id) => hubspot.associations.create(ctx, { from: { type: 'contact', id: '1' }, to: { type: 'deal', id } })],
  [(id) => hubspot.associations.list(ctx, { from: { type: 'contact', id }, toType: 'deal' })],
  [(id) => hubspot.associations.delete(ctx, { from: { type: 'contact', id }, to: { type: 'deal', id: '1' } })],
  [(id) => hubspot.associations.delete(ctx, { from: { type: 'contact', id: '1' }, to: { type: 'deal', id } })],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
