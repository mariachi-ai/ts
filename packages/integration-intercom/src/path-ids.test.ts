import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createIntercom } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let intercom: ReturnType<typeof make>;
const make = () => createIntercom({ accessToken: 't' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  intercom = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => intercom.contacts.get(ctx, id)],
  [(id) => intercom.contacts.update(ctx, { contactId: id, name: 'Ada' })],
  [(id) => intercom.contacts.findByExternalId(ctx, id)],
  [(id) => intercom.contacts.attachCompany(ctx, { contactId: id, companyId: 'c' })],
  [(id) => intercom.conversations.get(ctx, id)],
  [(id) => intercom.conversations.reply(ctx, { conversationId: id, adminId: 'a', body: 'hi' })],
  [(id) => intercom.conversations.close(ctx, { conversationId: id, adminId: 'a' })],
  [(id) => intercom.notes.create(ctx, { contactId: id, body: 'hi' })],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
