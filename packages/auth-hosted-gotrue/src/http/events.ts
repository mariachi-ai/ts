import { BaseController } from '@mariachi/api-facade';
import type { CommunicationLayer } from '@mariachi/communication';
import { AuthError, ConfigError, MariachiError } from '@mariachi/core';
import { parseStandardWebhookSecrets, verifyStandardWebhook } from '@mariachi/webhooks/verify';
import { normalizeIssuer } from '../issuer';
import { authUserEventSchema } from '../users/types';
import { AUTH_PATH } from './proxy';

/** Where the service delivers user events, on the app's own origin. */
export const AUTH_EVENTS_PATH = `${AUTH_PATH}/events`;

export interface AuthEventsOptions {
  /** The app's issuer (`AUTH_ISSUER`). An event naming another issuer is refused. */
  issuer: string;
  /** The events secret (`AUTH_EVENTS_SECRET`), `whsec_<base64>`; several joined by `|` during a rotation. */
  eventsSecret: string;
  /** How far the signed timestamp may be from now, either way, in seconds. Default 300. */
  toleranceSeconds?: number;
}

/**
 * Receives the service's user events at `POST /auth/v1/events`, on the app's API server:
 *
 * 1. Checks the Standard Webhooks signature over the raw body with the events secret, and that
 *    the signed timestamp is within five minutes. Otherwise 401 (`webhooks/unauthorized`).
 * 2. Parses the body (`user.created`, `user.updated`, `user.deleted`) and checks its issuer.
 *    Otherwise 400 (`webhooks/invalid-payload`).
 * 3. Calls `authUsers.applyEvent`, which records the signed `webhook-id` and applies the change in
 *    one transaction: a redelivery changes nothing.
 * 4. Answers 200 once it is stored, so the service stops retrying.
 *
 * The route is public (no auth strategy, no rate limit): the signature is what lets a delivery in.
 */
export class AuthEventsController extends BaseController {
  readonly prefix = '';
  private readonly issuer: string;
  private readonly keys: Buffer[];

  constructor(
    communication: CommunicationLayer,
    private readonly options: AuthEventsOptions,
  ) {
    super(communication);
    this.issuer = normalizeIssuer(options.issuer);
    try {
      this.keys = parseStandardWebhookSecrets(options.eventsSecret);
    } catch {
      throw new ConfigError('hosted-auth/invalid-config', 'Hosted auth: the events secret is not whsec_<base64>');
    }
  }

  init(): void {
    this.post(AUTH_EVENTS_PATH, { root: true, auth: false, rateLimit: false, bodyLimitBytes: 256 * 1024, summary: 'User events from the auth service' }, async (ctx, _body) => {
      const raw = ctx.request.rawBody;
      if (!raw || raw.length === 0) throw new AuthError('webhooks/unauthorized', 'The event has no body to verify');
      let eventId: string | undefined;
      try {
        ({ eventId } = verifyStandardWebhook(raw, ctx.request.headers, this.keys, { toleranceSeconds: this.options.toleranceSeconds ?? 300 }));
      } catch (error) {
        if (error instanceof MariachiError && error.code === 'webhooks/invalid-signature') {
          ctx.logger.warn({ reason: error.message }, 'auth event refused');
          throw new AuthError('webhooks/unauthorized', 'The event is not signed with the events secret, or its timestamp is too far from now');
        }
        throw error;
      }
      let json: unknown;
      try {
        json = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new MariachiError('webhooks/invalid-payload', 'The event is not JSON');
      }
      const parsed = authUserEventSchema.safeParse(json);
      if (!parsed.success) throw new MariachiError('webhooks/invalid-payload', 'The event is not a user event', { issues: parsed.error.issues.map((issue) => ({ path: issue.path, message: issue.message })) });
      if (parsed.data.issuer.replace(/\/+$/, '') !== this.issuer) throw new MariachiError('webhooks/invalid-payload', "The event is another issuer's");
      const { outcome } = await this.call<{ outcome: string }>(ctx, 'authUsers.applyEvent', { eventId, event: parsed.data });
      return { ok: true, outcome };
    });
  }
}
