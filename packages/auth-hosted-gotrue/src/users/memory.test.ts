import { describe, expect, it } from 'vitest';
import { createCommunication } from '@mariachi/communication';
import { createContext } from '@mariachi/core';
import { authUserStoreContract, userEvent } from '../test/contract';
import { MemoryAuthUserStore } from './memory';
import { AUTH_USER_PROCEDURES, registerAuthUserProcedures } from './procedures';
import { AuthUsers } from './service';

const silent = { info() {}, warn() {}, error() {}, debug() {}, child: () => silent };
const ctx = createContext({ logger: silent });

authUserStoreContract('memory', () => new MemoryAuthUserStore());

describe('AuthUsers', () => {
  it('forgets old event ids at most once per interval, and keeps them for the retention', async () => {
    const store = new MemoryAuthUserStore();
    let now = new Date('2026-12-01T00:00:00Z').getTime();
    const users = new AuthUsers(store, { now: () => new Date(now), eventRetentionMs: 1_000, pruneIntervalMs: 60_000 });
    const calls: Date[] = [];
    const prune = store.pruneEvents.bind(store);
    store.pruneEvents = async (c, before) => {
      calls.push(before);
      return prune(c, before);
    };
    await users.applyEvent(ctx, 'm1', userEvent('user.created', 'u1', '2026-12-01T10:00:00.000Z'));
    await users.applyEvent(ctx, 'm2', userEvent('user.created', 'u2', '2026-12-01T10:00:00.000Z'));
    expect(calls).toEqual([new Date(now - 1_000)]);
    now += 61_000;
    await users.applyEvent(ctx, 'm3', userEvent('user.created', 'u3', '2026-12-01T10:00:00.000Z'));
    expect(calls).toHaveLength(2);
  });

  it('a failing prune is logged, not thrown: the event is already stored', async () => {
    const store = new MemoryAuthUserStore();
    store.pruneEvents = async () => {
      throw new Error('database away');
    };
    await expect(new AuthUsers(store).applyEvent(ctx, 'm1', userEvent('user.created', 'u1', '2026-12-01T10:00:00.000Z'))).resolves.toBe('applied');
  });

  it('registers its procedures, which validate what they are given', async () => {
    const communication = createCommunication({}, { logger: silent });
    registerAuthUserProcedures(communication, new AuthUsers(new MemoryAuthUserStore()));
    expect(communication.procedures()).toEqual(expect.arrayContaining([...AUTH_USER_PROCEDURES]));
    expect(await communication.call(ctx, 'authUsers.ensure', { id: 'u1', email: 'a@example.com' })).toEqual({ status: 'active' });
    expect(await communication.call(ctx, 'authUsers.get', { id: 'u1' })).toMatchObject({ id: 'u1', email: 'a@example.com' });
    await expect(communication.call(ctx, 'authUsers.applyEvent', { eventId: 'm', event: { type: 'user.created' } })).rejects.toMatchObject({ code: 'validation/invalid-input' });
  });
});
