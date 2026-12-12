import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createCalCom } from './client';
import { calLink } from './links';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let calcom: ReturnType<typeof make>;
const make = () => createCalCom({ apiKey: 'k' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  calcom = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => calcom.bookings.get(ctx, id)],
  [(id) => calcom.bookings.cancel(ctx, { bookingUid: id })],
  [(id) => calcom.bookings.reschedule(ctx, { bookingUid: id, start: '2026-12-01T08:00:00Z' })],
  [(id) => calcom.bookings.confirm(ctx, id)],
  [(id) => calcom.bookings.decline(ctx, { bookingUid: id })],
  [(id) => calcom.eventTypes.get(ctx, id as never), 'refused'],
  [(id) => calcom.webhooks.delete(ctx, id as never), 'refused'],
  [(id) => (async () => provider.fetch(`${provider.url}/${calLink(id)}`))()],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
