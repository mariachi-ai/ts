import { decodeProtectedHeader } from 'jose';
import type { AuthProvider, AuthWebhookHandler, ResolvedIdentity } from '@mariachi/auth';
import { OidcAuthProvider, type ClaimSource } from '@mariachi/auth-oidc';
import { AuthError } from '@mariachi/core';
import { normalizeIssuer } from './issuer';

export interface HostedAuthVerifierOptions {
  /** The app's issuer, as its tokens carry it in `iss` (`AUTH_ISSUER`). */
  issuer: string;
  /** The `aud` its tokens carry: the app's tenant id at the service (`AUTH_AUDIENCE`). */
  audience: string;
  /**
   * The claim naming the user's organization, which becomes `tenantId`. Default `org_id`. Only a
   * claim the service sets (an access-token hook), never `user_metadata`, which users edit. A
   * token without it has no tenant: wrap the verifier in `withPersonalTenants` (`@mariachi/auth`).
   */
  tenantClaim?: ClaimSource<string>;
  /** How long the issuer's keys are trusted before they're read again, in ms. Default 60 000. */
  jwksCacheMaxAgeMs?: number;
  /** The least time between two key reads caused by an unknown `kid`, in ms. Default 5 000. */
  jwksCooldownMs?: number;
  /** Clock skew allowed on `exp`, `nbf` and `iat`, in seconds. Default 5. */
  clockToleranceSeconds?: number;
}

/**
 * Verifies the access tokens a hosted GoTrue-compatible service issues for this app, on
 * `@mariachi/auth-oidc`:
 *
 * - **ES256 only.** The header must say `ES256` and name a `kid`; HS256, `none` and every other
 *   algorithm are refused before any key is looked at.
 * - **The issuer's own keys.** The `kid` must be one of `<issuer>/.well-known/jwks.json`. An
 *   unknown `kid` makes the keys be read once more (a rotation), at most once per
 *   `jwksCooldownMs`; still unknown, the token is refused.
 * - **`iss`, `aud`, `exp` and `nbf`** are checked on every call; `iss` must be the issuer exactly,
 *   `aud` the app's tenant id.
 *
 * `sub` becomes `userId`, `session_id` `sessionId`, `role`/`roles` `roles`, and the whole verified
 * payload `claims` (`email`, `phone`, `aal`, `amr`, `is_anonymous`, ...). Failures throw
 * `auth/invalid-token` (401).
 */
export class HostedAuthVerifier implements AuthProvider {
  readonly name = 'hosted-gotrue';
  readonly issuer: string;
  private readonly oidc: OidcAuthProvider;

  constructor(options: HostedAuthVerifierOptions) {
    if (!options.audience) throw new AuthError('auth/invalid-config', 'Hosted auth: `audience` is required');
    this.issuer = normalizeIssuer(options.issuer);
    this.oidc = new OidcAuthProvider({
      issuer: this.issuer,
      audience: options.audience,
      algorithms: ['ES256'],
      jwksUrl: `${this.issuer}/.well-known/jwks.json`,
      tenantClaim: options.tenantClaim ?? 'org_id',
      rolesClaim: ['role', 'roles'],
      sessionClaim: 'session_id',
      jwksCacheMaxAgeMs: options.jwksCacheMaxAgeMs,
      jwksCooldownMs: options.jwksCooldownMs,
      clockToleranceSeconds: options.clockToleranceSeconds,
    });
  }

  async verify(token: string): Promise<ResolvedIdentity> {
    let header: { alg?: string; kid?: string };
    try {
      header = decodeProtectedHeader(token);
    } catch {
      throw new AuthError('auth/invalid-token', 'Hosted auth: the token is not a JWT');
    }
    if (header.alg !== 'ES256') throw new AuthError('auth/invalid-token', 'Hosted auth: only ES256 tokens are accepted');
    if (typeof header.kid !== 'string' || !header.kid) throw new AuthError('auth/invalid-token', 'Hosted auth: the token names no key (kid)');
    return this.oidc.verify(token);
  }

  /** The service's user events aren't an `AuthWebhookHandler`: mount `AuthEventsController` from `@mariachi/auth-hosted-gotrue/http`. */
  createWebhookHandler(): AuthWebhookHandler {
    throw new AuthError('auth/not-supported', 'Hosted auth: receive user events with AuthEventsController from @mariachi/auth-hosted-gotrue/http');
  }
}

/** The verifier for `bearerStrategy`. Wrap it in `withPersonalTenants` when users can be in no organization. */
export function createHostedAuthVerifier(options: HostedAuthVerifierOptions): HostedAuthVerifier {
  return new HostedAuthVerifier(options);
}
