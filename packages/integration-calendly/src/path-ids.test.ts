import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createCalendly } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let calendly: ReturnType<typeof make>;
const make = () => createCalendly({ accessToken: 't' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  calendly = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there: a URI's last part is the id. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => calendly.scheduledEvents.get(ctx, id), 'b'],
  [(id) => calendly.scheduledEvents.cancel(ctx, { event: id }), 'b'],
  [(id) => calendly.invitees.list(ctx, { event: id }), 'b'],
  [(id) => calendly.invitees.get(ctx, id), 'refused'],
  [(id) => calendly.noShows.delete(ctx, id), 'b'],
  [(id) => calendly.webhookSubscriptions.delete(ctx, id), 'b'],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
