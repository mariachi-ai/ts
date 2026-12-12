import { describe, expect, it } from 'vitest';
import { createContext } from '@mariachi/core';
import { AuthUsers } from '../users/service';
import { type AuthUserEvent, type AuthUserStore, toChange } from '../users/types';

const silent = { info() {}, warn() {}, error() {}, debug() {}, child: () => silent };
const ctx = createContext({ logger: silent, identityType: 'webhook' });
const fresh = () => `user-${crypto.randomUUID()}`;
const eventId = () => `msg_${crypto.randomUUID()}`;
const ISSUER = 'https://auth.example.com/t/tn_test';

/** A `user.created` / `user.updated` body as the service sends it. */
export function userEvent(type: 'user.created' | 'user.updated', id: string, updatedAt: string, overrides: Record<string, unknown> = {}): AuthUserEvent {
  return {
    type,
    occurred_at: updatedAt,
    issuer: ISSUER,
    user: {
      id,
      email: `${id}@example.com`,
      phone: null,
      email_verified: true,
      phone_verified: false,
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: updatedAt,
      last_sign_in_at: null,
      banned_until: null,
      providers: ['email'],
      user_metadata: { name: 'Ada' },
      app_metadata: { plan: 'pro' },
      ...overrides,
    },
  } as AuthUserEvent;
}

export function deletedEvent(id: string, occurredAt = '2026-12-01T13:00:00.000Z'): AuthUserEvent {
  return { type: 'user.deleted', occurred_at: occurredAt, issuer: ISSUER, user: { id } };
}

/** What every `AuthUserStore` must do. The memory store runs it in the unit tests, the Postgres store in the integration tests. */
export function authUserStoreContract(name: string, makeStore: () => AuthUserStore | Promise<AuthUserStore>): void {
  describe(`auth user store contract: ${name}`, () => {
    it('makes a row the first time a sub is seen, and leaves it alone after that', async () => {
      const store = await makeStore();
      const id = fresh();
      const first = await store.ensure(ctx, { id, email: 'ada@example.com', phone: null });
      expect(first).toMatchObject({ id, email: 'ada@example.com', phone: null, emailVerified: false, deletedAt: null });
      const again = await store.ensure(ctx, { id, email: 'changed@example.com' });
      expect(again.email).toBe('ada@example.com');
      expect(again.createdAt.getTime()).toBe(first.createdAt.getTime());
    });

    it('makes one row when the same sub is seen by concurrent requests', async () => {
      const store = await makeStore();
      const id = fresh();
      const rows = await Promise.all(Array.from({ length: 8 }, () => store.ensure(ctx, { id, email: 'ada@example.com' })));
      expect(new Set(rows.map((row) => row.id))).toEqual(new Set([id]));
      expect(new Set(rows.map((row) => row.createdAt.getTime())).size).toBe(1);
    });

    it('user.created fills a row a token already made (upsert by id)', async () => {
      const store = await makeStore();
      const id = fresh();
      await store.ensure(ctx, { id, email: `${id}@example.com` });
      expect(await store.apply(ctx, eventId(), toChange(userEvent('user.created', id, '2026-12-01T10:00:00.000Z')))).toBe('applied');
      expect(await store.get(ctx, id)).toMatchObject({
        id,
        emailVerified: true,
        providers: ['email'],
        userMetadata: { name: 'Ada' },
        appMetadata: { plan: 'pro' },
        serviceUpdatedAt: new Date('2026-12-01T10:00:00.000Z'),
      });
    });

    it('user.updated changes the fields; an older version arriving late changes nothing', async () => {
      const store = await makeStore();
      const id = fresh();
      await store.apply(ctx, eventId(), toChange(userEvent('user.created', id, '2026-12-01T10:00:00.000Z')));
      expect(await store.apply(ctx, eventId(), toChange(userEvent('user.updated', id, '2026-12-01T12:00:00.000Z', { email: 'new@example.com', banned_until: '2027-01-01T00:00:00.000Z' })))).toBe('applied');
      expect(await store.apply(ctx, eventId(), toChange(userEvent('user.updated', id, '2026-12-01T11:00:00.000Z', { email: 'old@example.com' })))).toBe('stale');
      expect(await store.get(ctx, id)).toMatchObject({ email: 'new@example.com', bannedUntil: new Date('2027-01-01T00:00:00.000Z') });
    });

    it('a redelivered event id changes nothing, even with a different body', async () => {
      const store = await makeStore();
      const id = fresh();
      const delivery = eventId();
      expect(await store.apply(ctx, delivery, toChange(userEvent('user.created', id, '2026-12-01T10:00:00.000Z')))).toBe('applied');
      expect(await store.apply(ctx, delivery, toChange(userEvent('user.updated', id, '2026-12-01T12:00:00.000Z', { email: 'replayed@example.com' })))).toBe('duplicate');
      expect((await store.get(ctx, id))?.email).toBe(`${id}@example.com`);
    });

    it('user.deleted empties the row and keeps it, so later events and tokens cannot bring the user back', async () => {
      const store = await makeStore();
      const id = fresh();
      await store.apply(ctx, eventId(), toChange(userEvent('user.created', id, '2026-12-01T10:00:00.000Z')));
      expect(await store.apply(ctx, eventId(), toChange(deletedEvent(id)))).toBe('applied');
      const deleted = await store.get(ctx, id);
      expect(deleted).toMatchObject({ id, email: null, phone: null, emailVerified: false, providers: [], userMetadata: {}, appMetadata: {}, deletedAt: new Date('2026-12-01T13:00:00.000Z') });
      expect(await store.apply(ctx, eventId(), toChange(userEvent('user.updated', id, '2026-12-01T14:00:00.000Z')))).toBe('stale');
      expect((await store.ensure(ctx, { id, email: 'back@example.com' })).deletedAt).not.toBeNull();
      expect((await store.get(ctx, id))?.email).toBeNull();
      // A second delete is harmless and keeps the first time
      await store.apply(ctx, eventId(), toChange(deletedEvent(id, '2026-12-02T00:00:00.000Z')));
      expect((await store.get(ctx, id))?.deletedAt).toEqual(new Date('2026-12-01T13:00:00.000Z'));
    });

    it('user.deleted for a user never seen leaves a tombstone, so a late user.created is refused', async () => {
      const store = await makeStore();
      const id = fresh();
      await store.apply(ctx, eventId(), toChange(deletedEvent(id)));
      expect(await store.apply(ctx, eventId(), toChange(userEvent('user.created', id, '2026-12-01T10:00:00.000Z')))).toBe('stale');
      expect((await store.get(ctx, id))?.deletedAt).not.toBeNull();
    });

    it('forgets event ids older than asked', async () => {
      const store = await makeStore();
      const delivery = eventId();
      await store.apply(ctx, delivery, toChange(userEvent('user.created', fresh(), '2026-12-01T10:00:00.000Z')));
      expect(await store.pruneEvents(ctx, new Date(Date.now() - 60_000))).toBe(0);
      expect(await store.pruneEvents(ctx, new Date(Date.now() + 60_000))).toBeGreaterThanOrEqual(1);
    });

    it('AuthUsers.ensure says whether the user may be let in', async () => {
      const store = await makeStore();
      const users = new AuthUsers(store);
      const active = fresh();
      expect(await users.ensure(ctx, { id: active })).toBe('active');
      const banned = fresh();
      await store.apply(ctx, eventId(), toChange(userEvent('user.created', banned, '2026-12-01T10:00:00.000Z', { banned_until: new Date(Date.now() + 3_600_000).toISOString() })));
      expect(await users.ensure(ctx, { id: banned })).toBe('banned');
      const unbanned = fresh();
      await store.apply(ctx, eventId(), toChange(userEvent('user.created', unbanned, '2026-12-01T10:00:00.000Z', { banned_until: '2020-01-01T00:00:00.000Z' })));
      expect(await users.ensure(ctx, { id: unbanned })).toBe('active');
      const deleted = fresh();
      await store.apply(ctx, eventId(), toChange(deletedEvent(deleted)));
      expect(await users.ensure(ctx, { id: deleted })).toBe('deleted');
    });
  });
}
