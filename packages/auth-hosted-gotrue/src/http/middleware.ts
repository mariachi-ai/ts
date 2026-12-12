import type { HttpMiddleware } from '@mariachi/api-facade';
import type { CommunicationLayer } from '@mariachi/communication';
import { AuthError } from '@mariachi/core';
import { normalizeIssuer } from '../issuer';

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

/**
 * Keeps the `users` table in step with sign-ins: on each request whose identity came from this
 * issuer's token, calls `authUsers.ensure` with the token's `sub` (and `email`, `phone`), which
 * makes the row the first time and only reads it after that. A user the service has deleted, or
 * banned until later, is refused (`auth/user-deleted`, `auth/user-banned`, 401) though their token
 * hasn't expired yet.
 *
 * ```ts
 * api.withMiddleware(authUsersMiddleware(communication, { issuer: settings.issuer }));
 * ```
 */
export function authUsersMiddleware(communication: Pick<CommunicationLayer, 'call'>, options: { issuer: string }): HttpMiddleware {
  const issuer = normalizeIssuer(options.issuer);
  return async (ctx, next) => {
    const claims = ctx.identity?.claims;
    const sub = text(claims?.sub);
    if (claims && sub && claims.iss === issuer) {
      const { status } = await (communication.call as (c: typeof ctx, n: string, i: unknown) => Promise<{ status: string }>)(ctx, 'authUsers.ensure', {
        id: sub,
        email: text(claims.email),
        phone: text(claims.phone),
      });
      if (status === 'deleted') throw new AuthError('auth/user-deleted', 'This account has been deleted');
      if (status === 'banned') throw new AuthError('auth/user-banned', 'This account is banned');
    }
    await next();
  };
}
