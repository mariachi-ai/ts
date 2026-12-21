import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createZendesk } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let zendesk: ReturnType<typeof make>;
const make = () => createZendesk({ subdomain: 'acme', clientId: 'c', clientSecret: 's' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  zendesk = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => zendesk.users.get(ctx, id as never), 'refused'],
  [(id) => zendesk.tickets.get(ctx, id as never), 'refused'],
  [(id) => zendesk.tickets.update(ctx, { ticketId: id as never, status: 'open' }), 'refused'],
  [(id) => zendesk.tickets.listRequested(ctx, { userId: id as never }), 'refused'],
  [(id) => zendesk.comments.list(ctx, { ticketId: id as never }), 'refused'],
  [(id) => zendesk.comments.add(ctx, { ticketId: id as never, body: 'hi' }), 'refused'],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
