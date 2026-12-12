import { eq, lt, sql } from 'drizzle-orm';
import type { Context } from '@mariachi/core';
import { compileTable, withTransaction, type DrizzleDb } from '@mariachi/database-postgres';
import { authUserEventsTable, authUsersTable } from '../schema/index';
import type { ApplyOutcome, AuthUser, AuthUserChange, AuthUserStore, FirstSight } from '../users/types';

const users = compileTable(authUsersTable);
const events = compileTable(authUserEventsTable);

type Row = typeof users.$inferSelect;

function toUser(row: Row): AuthUser {
  return {
    id: row.id,
    email: row.email ?? null,
    phone: row.phone ?? null,
    emailVerified: row.emailVerified,
    phoneVerified: row.phoneVerified,
    providers: Array.isArray(row.providers) ? (row.providers as string[]) : [],
    userMetadata: (row.userMetadata ?? {}) as Record<string, unknown>,
    appMetadata: (row.appMetadata ?? {}) as Record<string, unknown>,
    bannedUntil: row.bannedUntil ?? null,
    lastSignInAt: row.lastSignInAt ?? null,
    serviceCreatedAt: row.serviceCreatedAt ?? null,
    serviceUpdatedAt: row.serviceUpdatedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
  };
}

/**
 * The `users` and `auth_user_events` tables in Postgres. Add both to your schema
 * (`@mariachi/auth-hosted-gotrue/schema`) and generate a migration. Each write is one statement,
 * or one transaction for an event, so concurrent requests and redeliveries can't race.
 */
export class DrizzleAuthUserStore implements AuthUserStore {
  constructor(private readonly db: DrizzleDb) {}

  async get(_ctx: Context, id: string): Promise<AuthUser | null> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ? toUser(row) : null;
  }

  async ensure(_ctx: Context, first: FirstSight): Promise<AuthUser> {
    // Read first: a user already known costs one indexed read and no write
    const [existing] = await this.db.select().from(users).where(eq(users.id, first.id)).limit(1);
    if (existing) return toUser(existing);
    await this.db
      .insert(users)
      .values({ id: first.id, email: first.email ?? null, phone: first.phone ?? null })
      .onConflictDoNothing({ target: users.id });
    const [row] = await this.db.select().from(users).where(eq(users.id, first.id)).limit(1);
    return toUser(row);
  }

  async apply(ctx: Context, eventId: string, change: AuthUserChange): Promise<ApplyOutcome> {
    return withTransaction(this.db, ctx, async (tx) => {
      const recorded = await tx.insert(events).values({ id: eventId }).onConflictDoNothing({ target: events.id }).returning({ id: events.id });
      if (recorded.length === 0) return 'duplicate';

      if (change.kind === 'delete') {
        // Emptied and kept: a tombstone, so a late user.created or user.updated can't bring the user back
        const emptied = {
          email: null,
          phone: null,
          emailVerified: false,
          phoneVerified: false,
          providers: [],
          userMetadata: {},
          appMetadata: {},
          bannedUntil: null,
          lastSignInAt: null,
        };
        await tx
          .insert(users)
          .values({ id: change.id, ...emptied, deletedAt: change.occurredAt })
          .onConflictDoUpdate({
            target: users.id,
            set: { ...emptied, deletedAt: sql`coalesce(${users.deletedAt}, excluded.deleted_at)`, updatedAt: sql`now()` },
          });
        return 'applied';
      }

      const { user } = change;
      const written = await tx
        .insert(users)
        .values(user)
        .onConflictDoUpdate({
          target: users.id,
          set: {
            email: sql`excluded.email`,
            phone: sql`excluded.phone`,
            emailVerified: sql`excluded.email_verified`,
            phoneVerified: sql`excluded.phone_verified`,
            providers: sql`excluded.providers`,
            userMetadata: sql`excluded.user_metadata`,
            appMetadata: sql`excluded.app_metadata`,
            bannedUntil: sql`excluded.banned_until`,
            lastSignInAt: sql`excluded.last_sign_in_at`,
            serviceCreatedAt: sql`coalesce(excluded.service_created_at, ${users.serviceCreatedAt})`,
            serviceUpdatedAt: sql`coalesce(excluded.service_updated_at, ${users.serviceUpdatedAt})`,
            updatedAt: sql`now()`,
          },
          // Never a deleted user, and never an older version over a newer one
          setWhere: sql`${users.deletedAt} is null and (${users.serviceUpdatedAt} is null or excluded.service_updated_at is null or ${users.serviceUpdatedAt} <= excluded.service_updated_at)`,
        })
        .returning({ id: users.id });
      return written.length > 0 ? 'applied' : 'stale';
    });
  }

  async pruneEvents(_ctx: Context, before: Date): Promise<number> {
    const removed = await this.db.delete(events).where(lt(events.receivedAt, before)).returning({ id: events.id });
    return removed.length;
  }
}
