import type { CommunicationLayer } from '@mariachi/communication';
import { z } from 'zod';
import type { AuthUsers } from './service';
import { authUserEventSchema } from './types';

/** The names of the procedures `registerAuthUserProcedures` registers. */
export const AUTH_USER_PROCEDURES = ['authUsers.get', 'authUsers.ensure', 'authUsers.applyEvent'] as const;

const authUserSchema = z.object({
  id: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  emailVerified: z.boolean(),
  phoneVerified: z.boolean(),
  providers: z.array(z.string()),
  userMetadata: z.record(z.unknown()),
  appMetadata: z.record(z.unknown()),
  bannedUntil: z.date().nullable(),
  lastSignInAt: z.date().nullable(),
  serviceCreatedAt: z.date().nullable(),
  serviceUpdatedAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
  deletedAt: z.date().nullable(),
});

/**
 * Registers the users procedures, so the HTTP side (`authUsersMiddleware`, `AuthEventsController`)
 * and the app's own controllers call them instead of the service:
 *
 * - `authUsers.get` `{ id }` → the row, or null.
 * - `authUsers.ensure` `{ id, email?, phone? }` → `{ status: 'active' | 'banned' | 'deleted' }`.
 * - `authUsers.applyEvent` `{ eventId, event }` → `{ outcome: 'applied' | 'stale' | 'duplicate' }`.
 */
export function registerAuthUserProcedures(communication: Pick<CommunicationLayer, 'register'>, users: AuthUsers): void {
  communication.register('authUsers.get', {
    schema: { input: z.object({ id: z.string().min(1) }), output: authUserSchema.nullable() },
    handler: (ctx, input) => users.get(ctx, input.id),
  });
  communication.register('authUsers.ensure', {
    schema: {
      input: z.object({ id: z.string().min(1), email: z.string().nullable().optional(), phone: z.string().nullable().optional() }),
      output: z.object({ status: z.enum(['active', 'banned', 'deleted']) }),
    },
    handler: async (ctx, input) => ({ status: await users.ensure(ctx, input) }),
  });
  communication.register('authUsers.applyEvent', {
    schema: {
      input: z.object({ eventId: z.string().min(1), event: authUserEventSchema }),
      output: z.object({ outcome: z.enum(['applied', 'stale', 'duplicate']) }),
    },
    handler: async (ctx, input) => ({ outcome: await users.applyEvent(ctx, input.eventId, input.event) }),
  });
}
