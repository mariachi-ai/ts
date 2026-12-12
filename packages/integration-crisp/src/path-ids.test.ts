import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createCrisp } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let crisp: ReturnType<typeof make>;
const make = () => createCrisp({ websiteId: 'site', tokenIdentifier: 'i', tokenKey: 'k' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  crisp = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => crisp.people.get(ctx, id)],
  [(id) => crisp.people.update(ctx, { peopleId: id, nickname: 'Ada' })],
  [(id) => crisp.people.updateData(ctx, { peopleId: id, data: { plan: 'team' } })],
  [(id) => crisp.people.addEvent(ctx, { peopleId: id, text: 'signed up' })],
  [(id) => crisp.conversations.get(ctx, id)],
  [(id) => crisp.conversations.sendMessage(ctx, { sessionId: id, content: 'hi' })],
  [(id) => crisp.conversations.setState(ctx, { sessionId: id, state: 'resolved' })],
  [(id) => crisp.conversations.getMeta(ctx, id)],
  [(id) => crisp.conversations.updateMeta(ctx, { sessionId: id, nickname: 'Ada' })],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
