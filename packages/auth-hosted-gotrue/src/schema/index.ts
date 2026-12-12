import { column, defineTable, index } from '@mariachi/database';

/**
 * The app's `users` table, one row per person who has signed in, keyed by their tokens' `sub`.
 * A row is made the first time a verified token is seen, then kept up to date by the service's
 * `user.*` events. It is the app's own copy: join on `users.id` from anything a user owns.
 *
 * It replaces `usersTable` from `@mariachi/database` (also named `users`): export one of the two
 * from your schema, never both. Users aren't tenant-scoped (a person can be in several tenants).
 */
export const authUsersTable = defineTable(
  'users',
  {
    /** The `sub` of the user's tokens: the service's user id. */
    id:               column.text().primaryKey(),
    email:            column.text(),
    phone:            column.text(),
    emailVerified:    column.boolean().notNull().default(false),
    phoneVerified:    column.boolean().notNull().default(false),
    providers:        column.json().notNull().default([]),
    userMetadata:     column.json().notNull().default({}),
    appMetadata:      column.json().notNull().default({}),
    bannedUntil:      column.timestamp(),
    lastSignInAt:     column.timestamp(),
    /** The service's own `created_at` and `updated_at`; the second orders events that arrive out of order. */
    serviceCreatedAt: column.timestamp(),
    serviceUpdatedAt: column.timestamp(),
    createdAt:        column.timestamp().notNull().defaultNow(),
    updatedAt:        column.timestamp().notNull().defaultNow(),
    /** Set by `user.deleted`; the row is emptied and stays, so a late event can't recreate the user. */
    deletedAt:        column.timestamp(),
  },
  {
    tenantColumn: false,
    indexes: [index('users_email_idx').on('email')],
  },
);

/** The ids of the user events already applied, so a redelivery changes nothing. Old ids are forgotten after two days. */
export const authUserEventsTable = defineTable(
  'auth_user_events',
  {
    /** The delivery's `webhook-id`. */
    id:         column.text().primaryKey(),
    receivedAt: column.timestamp().notNull().defaultNow(),
  },
  {
    tenantColumn: false,
    softDeleteColumn: false,
    indexes: [index('auth_user_events_received_at_idx').on('receivedAt')],
  },
);
