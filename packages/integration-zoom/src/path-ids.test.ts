import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createZoom } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let zoom: ReturnType<typeof make>;
const make = () => createZoom({ accountId: 'a', clientId: 'c', clientSecret: 's' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  zoom = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => zoom.meetings.create(ctx, { userId: id, topic: 'Intro', startTime: '2026-12-01T08:00:00Z', duration: 30 })],
  [(id) => zoom.meetings.list(ctx, { userId: id })],
  [(id) => zoom.users.get(ctx, id)],
  [(id) => zoom.meetings.get(ctx, { meetingId: id }), 'refused'],
  [(id) => zoom.meetings.update(ctx, { meetingId: id, topic: 'b' }), 'refused'],
  [(id) => zoom.meetings.delete(ctx, { meetingId: id }), 'refused'],
  [(id) => zoom.pastMeetings.get(ctx, id), 'a%252Fb'],
  [(id) => zoom.pastMeetings.participants(ctx, { meetingId: id }), 'a%252Fb'],
  [(id) => zoom.recordings.get(ctx, id), 'a%252Fb'],
  [(id) => zoom.transcripts.get(ctx, id), 'a%252Fb'],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});

describe('a download and redirects', () => {
  it('follows a redirect to another origin without the credential', async () => {
    const elsewhere = await localProvider(() => ({ text: 'content' }));
    const moved = await localProvider((r) =>
      r.path.startsWith('/oauth/') ? { json: { access_token: 'the-access-token', token_type: 'Bearer', expires_in: 3600 } } : { status: 302, text: '', headers: { location: `${elsewhere.url}/file` } },
    );
    const client = createZoom({ accountId: 'a', clientId: 'c', clientSecret: 'the-client-secret' }, { fetch: moved.fetch });
    const file = await client.recordings.download(ctx, { downloadUrl: 'https://zoom.us/rec/download/1' });
    expect(await new Response(file.body).text()).toBe('content');
    expect(moved.requests.at(-1)!.headers.authorization).toBe('Bearer the-access-token');
    expect(elsewhere.requests.map((r) => [r.method, r.path, r.body])).toEqual([['GET', '/file', '']]);
    expect(elsewhere.requests[0]!.headers).not.toHaveProperty('authorization');
    expect(JSON.stringify(elsewhere.requests)).not.toMatch(/the-access-token|the-client-secret/);
    await moved.close();
    await elsewhere.close();
  });
});
