import type { Context } from '@mariachi/core';
import { z } from 'zod';

/** The event types the service sends. */
export const AUTH_USER_EVENT_TYPES = ['user.created', 'user.updated', 'user.deleted'] as const;
export type AuthUserEventType = (typeof AUTH_USER_EVENT_TYPES)[number];

const timestamp = z.string().datetime({ offset: true });
const record = z.record(z.unknown());

/** The user as `user.created` and `user.updated` describe them. */
export const authUserPayloadSchema = z.object({
  id: z.string().min(1),
  email: z.string().nullable().default(null),
  phone: z.string().nullable().default(null),
  email_verified: z.boolean().default(false),
  phone_verified: z.boolean().default(false),
  created_at: timestamp.nullable().default(null),
  updated_at: timestamp.nullable().default(null),
  last_sign_in_at: timestamp.nullable().default(null),
  banned_until: timestamp.nullable().default(null),
  providers: z.array(z.string()).default([]),
  user_metadata: record.nullable().default({}).transform((value) => value ?? {}),
  app_metadata: record.nullable().default({}).transform((value) => value ?? {}),
});

const envelope = { occurred_at: timestamp, issuer: z.string().min(1) };

/**
 * An event's body, as the service signs it. `user.deleted` carries only the user's id. Fields the
 * contract doesn't name are dropped; missing optional ones take their empty value.
 */
export const authUserEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('user.created'), ...envelope, user: authUserPayloadSchema }),
  z.object({ type: z.literal('user.updated'), ...envelope, user: authUserPayloadSchema }),
  z.object({ type: z.literal('user.deleted'), ...envelope, user: z.object({ id: z.string().min(1) }) }),
]);

export type AuthUserEvent = z.infer<typeof authUserEventSchema>;
export type AuthUserPayload = z.infer<typeof authUserPayloadSchema>;

/** A row of the app's `users` table. */
export interface AuthUser {
  /** The user's id at the service: the `sub` of their tokens. */
  id: string;
  email: string | null;
  phone: string | null;
  /** The service's word that the address is the user's. Never from `userMetadata`, which the user edits. */
  emailVerified: boolean;
  phoneVerified: boolean;
  /** How the user can sign in: `email`, `phone`, `google`, ... */
  providers: string[];
  /** What the user may write about themselves (name, avatar). Never trust it for access. */
  userMetadata: Record<string, unknown>;
  /** What only the service and its admin API write (roles, plan): safe for access decisions. */
  appMetadata: Record<string, unknown>;
  bannedUntil: Date | null;
  lastSignInAt: Date | null;
  /** When the service made and last changed the user (`created_at`, `updated_at` of its events). */
  serviceCreatedAt: Date | null;
  serviceUpdatedAt: Date | null;
  /** When this row was made and last written. */
  createdAt: Date;
  updatedAt: Date;
  /** Set by `user.deleted`. The row stays, emptied, so a late event can't bring the user back. */
  deletedAt: Date | null;
}

/** What a verified token says about a user seen for the first time. */
export interface FirstSight {
  id: string;
  email?: string | null;
  phone?: string | null;
}

/** A change an event asks for, in the store's terms. */
export type AuthUserChange =
  | {
      kind: 'upsert';
      user: Pick<AuthUser, 'id' | 'email' | 'phone' | 'emailVerified' | 'phoneVerified' | 'providers' | 'userMetadata' | 'appMetadata' | 'bannedUntil' | 'lastSignInAt' | 'serviceCreatedAt' | 'serviceUpdatedAt'>;
    }
  | { kind: 'delete'; id: string; occurredAt: Date };

/**
 * - `applied`: the row was written.
 * - `stale`: the row is deleted, or already holds a newer version of the user; nothing changed.
 * - `duplicate`: this event id was applied before; nothing changed.
 */
export type ApplyOutcome = 'applied' | 'stale' | 'duplicate';

/**
 * Where the app's users are kept. `DrizzleAuthUserStore` (`@mariachi/auth-hosted-gotrue/postgres`)
 * in an app, `MemoryAuthUserStore` in tests; both pass the same contract.
 */
export interface AuthUserStore {
  get(ctx: Context, id: string): Promise<AuthUser | null>;
  /** Makes the row if there is none (from a verified token), and returns the row either way. Never changes an existing one. */
  ensure(ctx: Context, user: FirstSight): Promise<AuthUser>;
  /**
   * Records `eventId` and applies the change, both or neither: an id seen before is `duplicate`.
   * An upsert applies only to a row that isn't deleted and holds no newer `serviceUpdatedAt`; a
   * delete always applies, empties the row and keeps it as a tombstone.
   */
  apply(ctx: Context, eventId: string, change: AuthUserChange): Promise<ApplyOutcome>;
  /** Forgets event ids recorded before `before`. Returns how many. */
  pruneEvents(ctx: Context, before: Date): Promise<number>;
}

/** An event, as the store applies it. */
export function toChange(event: AuthUserEvent): AuthUserChange {
  if (event.type === 'user.deleted') return { kind: 'delete', id: event.user.id, occurredAt: new Date(event.occurred_at) };
  const u = event.user;
  const date = (value: string | null) => (value ? new Date(value) : null);
  return {
    kind: 'upsert',
    user: {
      id: u.id,
      email: u.email,
      phone: u.phone,
      emailVerified: u.email_verified,
      phoneVerified: u.phone_verified,
      providers: u.providers,
      userMetadata: u.user_metadata,
      appMetadata: u.app_metadata,
      bannedUntil: date(u.banned_until),
      lastSignInAt: date(u.last_sign_in_at),
      serviceCreatedAt: date(u.created_at),
      // An event without updated_at still orders after nothing: it is applied unless the row is deleted
      serviceUpdatedAt: date(u.updated_at),
    },
  };
}
