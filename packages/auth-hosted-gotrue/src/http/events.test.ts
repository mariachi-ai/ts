import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiServer } from '@mariachi/api-facade';
import { createCommunication } from '@mariachi/communication';
import { createContext } from '@mariachi/core';
import { signStandardWebhook } from '@mariachi/webhooks/verify';
import { registerAuthUserProcedures } from '../users/procedures';
import { MemoryAuthUserStore } from '../users/memory';
import { AuthUsers } from '../users/service';
import { deletedEvent, userEvent } from '../test/contract';
import { FakeIssuer } from '../test/fake-issuer';
import { send } from '../test/http';
import { AuthEventsController } from './events';
import { mountAuthProxy } from './proxy';

const silent = { info() {}, warn() {}, error() {}, debug() {}, child: () => silent };
const ctx = createContext({ logger: silent });
const key = randomBytes(32);
const SECRET = `whsec_${key.toString('base64')}`;
const ISSUER = 'https://auth.example.com/t/tn_test';
const upstream = new FakeIssuer();

let store: MemoryAuthUserStore;
let base: string;
let close: () => Promise<void>;

function signed(body: unknown, options: { id?: string; timestamp?: number; secret?: Buffer } = {}) {
  const raw = JSON.stringify(body);
  const id = options.id ?? `msg_${crypto.randomUUID()}`;
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  return {
    method: 'POST',
    path: '/auth/v1/events',
    headers: {
      host: 'app.example.com',
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(timestamp),
      'webhook-signature': signStandardWebhook(options.secret ?? key, id, timestamp, raw),
    },
    body: raw,
  };
}

beforeAll(async () => {
  await upstream.start();
  const communication = createCommunication({}, { logger: silent });
  store = new MemoryAuthUserStore();
  registerAuthUserProcedures(communication, new AuthUsers(store));
  const api = createApiServer({ name: 'events-test', logger: silent, prefix: '/api' }).registerController(new AuthEventsController(communication, { issuer: ISSUER, eventsSecret: SECRET }));
  // The proxy is on the same server, as in an app: the receiver's route wins over its wildcard
  mountAuthProxy(api, { issuer: upstream.issuer, serverKey: 'sk_test_0123456789abcdef', serverKeyHeader: 'X-App-Server-Key' });
  base = await api.listen(0, '127.0.0.1');
  close = async () => {
    await api.close();
    await upstream.stop();
  };
});
afterAll(() => close());
beforeEach(() => {
  upstream.requests.length = 0;
});

describe('POST /auth/v1/events', () => {
  it('applies user.created, user.updated and user.deleted, answering 200 once stored, and is never proxied', async () => {
    const id = `user-${crypto.randomUUID()}`;
    const created = await send(base, signed(userEvent('user.created', id, '2026-12-01T10:00:00.000Z')));
    expect(created.status).toBe(200);
    expect(JSON.parse(created.body)).toEqual({ ok: true, outcome: 'applied' });
    expect(await store.get(ctx, id)).toMatchObject({ email: `${id}@example.com`, emailVerified: true, appMetadata: { plan: 'pro' } });

    const updated = await send(base, signed(userEvent('user.updated', id, '2026-12-01T11:00:00.000Z', { email: 'new@example.com', user_metadata: { name: 'Ada L.' } })));
    expect(JSON.parse(updated.body).outcome).toBe('applied');
    expect(await store.get(ctx, id)).toMatchObject({ email: 'new@example.com', userMetadata: { name: 'Ada L.' } });

    const deleted = await send(base, signed(deletedEvent(id)));
    expect(JSON.parse(deleted.body).outcome).toBe('applied');
    expect(await store.get(ctx, id)).toMatchObject({ email: null, deletedAt: new Date('2026-12-01T13:00:00.000Z') });
    expect(upstream.requests).toHaveLength(0);
  });

  it('drops a replayed webhook-id: 200, nothing changes', async () => {
    const id = `user-${crypto.randomUUID()}`;
    const delivery = signed(userEvent('user.created', id, '2026-12-01T10:00:00.000Z'));
    expect(JSON.parse((await send(base, delivery)).body).outcome).toBe('applied');
    const replay = await send(base, delivery);
    expect(replay.status).toBe(200);
    expect(JSON.parse(replay.body).outcome).toBe('duplicate');
    // The same id with a newer body, re-signed: still the same delivery
    const sameId = signed(userEvent('user.updated', id, '2026-12-01T12:00:00.000Z', { email: 'other@example.com' }), { id: delivery.headers['webhook-id'] });
    expect(JSON.parse((await send(base, sameId)).body).outcome).toBe('duplicate');
    expect((await store.get(ctx, id))?.email).toBe(`${id}@example.com`);
  });

  it('is idempotent when deliveries arrive out of order', async () => {
    const id = `user-${crypto.randomUUID()}`;
    await send(base, signed(userEvent('user.updated', id, '2026-12-01T12:00:00.000Z', { email: 'newest@example.com' })));
    const late = await send(base, signed(userEvent('user.created', id, '2026-12-01T10:00:00.000Z')));
    expect(JSON.parse(late.body).outcome).toBe('stale');
    expect((await store.get(ctx, id))?.email).toBe('newest@example.com');
  });

  it('refuses a wrong signature, a wrong secret, a missing header and a tampered body with 401', async () => {
    const event = userEvent('user.created', 'user-x', '2026-12-01T10:00:00.000Z');
    const wrongKey = await send(base, signed(event, { secret: randomBytes(32) }));
    expect(wrongKey.status).toBe(401);
    expect(JSON.parse(wrongKey.body).error.code).toBe('webhooks/unauthorized');

    const signedEvent = signed(event);
    const { 'webhook-signature': _dropped, ...unsigned } = signedEvent.headers;
    const missing = { ...signedEvent, headers: unsigned };
    expect((await send(base, missing)).status).toBe(401);

    const tampered = signed(event);
    tampered.body = tampered.body.replace('user-x', 'user-y');
    expect((await send(base, tampered)).status).toBe(401);
    expect(await store.get(ctx, 'user-x')).toBeNull();
    expect(await store.get(ctx, 'user-y')).toBeNull();
  });

  it('refuses a timestamp more than five minutes off, either way', async () => {
    const event = userEvent('user.created', 'user-late', '2026-12-01T10:00:00.000Z');
    const now = Math.floor(Date.now() / 1000);
    // Ten seconds clear of the limit: one second over is back inside it once the clock ticks
    expect((await send(base, signed(event, { timestamp: now - 310 }))).status).toBe(401);
    expect((await send(base, signed(event, { timestamp: now + 310 }))).status).toBe(401);
    expect((await send(base, signed(event, { timestamp: now - 290 }))).status).toBe(200);
  });

  it("refuses with 400 a signed body that isn't a user event, or is another issuer's", async () => {
    const bad = await send(base, signed({ type: 'user.renamed', occurred_at: '2026-12-01T10:00:00Z', issuer: ISSUER, user: { id: 'u' } }));
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body).error.code).toBe('webhooks/invalid-payload');
    const other = await send(base, signed({ ...userEvent('user.created', 'user-o', '2026-12-01T10:00:00.000Z'), issuer: 'https://auth.example.com/t/tn_other' }));
    expect(other.status).toBe(400);
    expect(await store.get(ctx, 'user-o')).toBeNull();
  });

  it('wants a whsec_ events secret', () => {
    const communication = createCommunication({}, { logger: silent });
    expect(() => new AuthEventsController(communication, { issuer: ISSUER, eventsSecret: 'not a secret' })).toThrow(/whsec_/);
  });
});
