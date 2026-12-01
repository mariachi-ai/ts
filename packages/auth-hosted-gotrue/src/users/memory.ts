import type { Context } from '@mariachi/core';
import type { ApplyOutcome, AuthUser, AuthUserChange, AuthUserStore, FirstSight } from './types';

function emptyUser(id: string, now: Date): AuthUser {
  return {
    id,
    email: null,
    phone: null,
    emailVerified: false,
    phoneVerified: false,
    providers: [],
    userMetadata: {},
    appMetadata: {},
    bannedUntil: null,
    lastSignInAt: null,
    serviceCreatedAt: null,
    serviceUpdatedAt: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

/** Whether an upsert carrying `incoming` may overwrite a row holding `current`: never an older version. */
export function isNewerOrSame(current: Date | null, incoming: Date | null): boolean {
  return current === null || incoming === null || current.getTime() <= incoming.getTime();
}

const copy = (user: AuthUser): AuthUser => structuredClone(user);

/** The users table in process memory: for tests and a single process. Behaves as the Postgres store does. */
export class MemoryAuthUserStore implements AuthUserStore {
  private readonly users = new Map<string, AuthUser>();
  private readonly events = new Map<string, Date>();

  async get(_ctx: Context, id: string): Promise<AuthUser | null> {
    const user = this.users.get(id);
    return user ? copy(user) : null;
  }

  async ensure(_ctx: Context, first: FirstSight): Promise<AuthUser> {
    let user = this.users.get(first.id);
    if (!user) {
      user = { ...emptyUser(first.id, new Date()), email: first.email ?? null, phone: first.phone ?? null };
      this.users.set(first.id, user);
    }
    return copy(user);
  }

  async apply(_ctx: Context, eventId: string, change: AuthUserChange): Promise<ApplyOutcome> {
    if (this.events.has(eventId)) return 'duplicate';
    this.events.set(eventId, new Date());
    const now = new Date();
    if (change.kind === 'delete') {
      const current = this.users.get(change.id);
      this.users.set(change.id, {
        ...emptyUser(change.id, current?.createdAt ?? now),
        serviceCreatedAt: current?.serviceCreatedAt ?? null,
        serviceUpdatedAt: current?.serviceUpdatedAt ?? null,
        updatedAt: now,
        deletedAt: current?.deletedAt ?? change.occurredAt,
      });
      return 'applied';
    }
    const current = this.users.get(change.user.id);
    if (current && (current.deletedAt || !isNewerOrSame(current.serviceUpdatedAt, change.user.serviceUpdatedAt))) return 'stale';
    this.users.set(change.user.id, {
      ...(current ?? emptyUser(change.user.id, now)),
      ...structuredClone(change.user),
      serviceUpdatedAt: change.user.serviceUpdatedAt ?? current?.serviceUpdatedAt ?? null,
      updatedAt: now,
    });
    return 'applied';
  }

  async pruneEvents(_ctx: Context, before: Date): Promise<number> {
    let removed = 0;
    for (const [id, at] of this.events) {
      if (at < before) {
        this.events.delete(id);
        removed++;
      }
    }
    return removed;
  }
}
