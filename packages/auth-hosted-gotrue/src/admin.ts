import { hideContents } from '@mariachi/config';
import { ConfigError, type Context } from '@mariachi/core';
import { z } from 'zod';
import { HostedAuthError } from './errors';
import { assertServerKey, DEFAULT_VISITOR_HOST_HEADER, headerNameProblem, isCustomHostHeader } from './headers';
import { contextHost, TrustedProxies, validHost } from './http/client-address';
import { normalizeIssuer } from './issuer';

export interface HostedAuthAdminOptions {
  /** The app's issuer (`AUTH_ISSUER`); the admin API is under it. */
  issuer: string;
  /** The app's server key (`AUTH_SERVER_KEY`), sent as `Authorization: Bearer`. */
  serverKey: string;
  /**
   * The header the service reads the app's host from (`AUTH_VISITOR_HOST_HEADER`). Default
   * `X-Forwarded-Host`. Only `inviteUser` and `generateLink` send it, because a link is for a host:
   * the call's `linkHost`, else the client's. With neither, and a header of your own, it's the host of
   * the request the app is answering (the call's `ctx`); otherwise none is sent.
   */
  visitorHostHeader?: string;
  /**
   * The app's public host (`app.example.com`), for the links `inviteUser` and `generateLink` make.
   * Name it when they're called from a job, or from a host of the app's that the service doesn't
   * allow, such as an internal admin domain.
   */
  linkHost?: string;
  /** The app's own reverse proxies (`AUTH_TRUSTED_PROXIES`), which may say a request's host in `X-Forwarded-Host`. Default none. */
  trustedProxies?: readonly string[];
  /** How long one call may take, in ms. Default 10 000. */
  timeoutMs?: number;
  /** The `fetch` to call the service with (tests). */
  fetch?: typeof fetch;
}

const date = z
  .string()
  .nullish()
  .transform((value) => (value ? new Date(value) : null));
const record = z
  .record(z.unknown())
  .nullish()
  .transform((value) => value ?? {});

/** A user as the admin API returns one. */
const serviceUser = z
  .object({
    id: z.string(),
    email: z.string().nullish(),
    phone: z.string().nullish(),
    role: z.string().nullish(),
    email_confirmed_at: date,
    phone_confirmed_at: date,
    last_sign_in_at: date,
    banned_until: date,
    created_at: date,
    updated_at: date,
    is_anonymous: z.boolean().nullish(),
    user_metadata: record,
    app_metadata: record,
  })
  .transform(
    (u): AdminUser => ({
      id: u.id,
      email: u.email || null,
      phone: u.phone || null,
      role: u.role || null,
      emailConfirmedAt: u.email_confirmed_at,
      phoneConfirmedAt: u.phone_confirmed_at,
      lastSignInAt: u.last_sign_in_at,
      bannedUntil: u.banned_until,
      createdAt: u.created_at,
      updatedAt: u.updated_at,
      isAnonymous: u.is_anonymous ?? false,
      userMetadata: u.user_metadata,
      appMetadata: u.app_metadata,
    }),
  );

export interface AdminUser {
  id: string;
  email: string | null;
  phone: string | null;
  role: string | null;
  emailConfirmedAt: Date | null;
  phoneConfirmedAt: Date | null;
  lastSignInAt: Date | null;
  bannedUntil: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  isAnonymous: boolean;
  userMetadata: Record<string, unknown>;
  appMetadata: Record<string, unknown>;
}

/** What `updateUser` may change. Unset fields stay as they are. */
export interface AdminUserUpdate {
  email?: string;
  phone?: string;
  password?: string;
  /** Mark the email address confirmed without a link. */
  emailConfirm?: boolean;
  phoneConfirm?: boolean;
  userMetadata?: Record<string, unknown>;
  /** Only the server writes this: safe for roles, plans, flags. */
  appMetadata?: Record<string, unknown>;
  /** `'24h'`, `'100y'`, ..., or `'none'` to lift a ban. */
  banDuration?: string;
}

export type GenerateLinkType = 'signup' | 'invite' | 'magiclink' | 'recovery' | 'email_change_current' | 'email_change_new';

export interface GenerateLinkInput {
  type: GenerateLinkType;
  email: string;
  /** Required for `signup`. */
  password?: string;
  /** Required for the `email_change_*` types. */
  newEmail?: string;
  /** `user_metadata` for a user the link makes (`signup`, `invite`). */
  data?: Record<string, unknown>;
  /** Where the link lands after it's used: one of the app's allowed redirect URLs. */
  redirectTo?: string;
  /** The app's host the link is for, in place of the client's `linkHost`. */
  linkHost?: string;
}

export interface GeneratedLink {
  /** The link to send. It signs the user in: treat it as a password. */
  actionLink: string;
  /** The one-time code the link carries, for an email that shows the code instead. */
  emailOtp: string | null;
  hashedToken: string | null;
  verificationType: string | null;
  redirectTo: string | null;
  user: AdminUser;
}

const generatedLink = z
  .object({
    action_link: z.string(),
    email_otp: z.string().nullish(),
    hashed_token: z.string().nullish(),
    verification_type: z.string().nullish(),
    redirect_to: z.string().nullish(),
    // GoTrue puts the user's fields beside the link's; some versions nest them under `user`
    user: z.unknown().optional(),
  })
  .passthrough();

const USER_EXISTS = new Set(['email_exists', 'phone_exists', 'user_already_exists']);

/**
 * The service's admin API for this app, with the server key: list, read, change and delete users,
 * invite one, and make sign-in links. Server-side only. Every call takes `ctx` first and fails with
 * a `HostedAuthError` (see `errors.ts` for the codes). The key is never logged: the client logs as
 * `[HostedAuthAdmin]`, and no error carries a header.
 */
export class HostedAuthAdmin {
  private readonly issuer: string;
  private readonly trusted: TrustedProxies;
  private readonly hostHeader: string;
  private readonly linkHost: string | undefined;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: HostedAuthAdminOptions) {
    this.issuer = normalizeIssuer(options.issuer);
    assertServerKey(options.serverKey, 'Hosted auth admin');
    this.trusted = new TrustedProxies(options.trustedProxies ?? []);
    this.hostHeader = options.visitorHostHeader ?? DEFAULT_VISITOR_HOST_HEADER;
    const problem = headerNameProblem(this.hostHeader, DEFAULT_VISITOR_HOST_HEADER);
    if (problem) throw new ConfigError('hosted-auth/invalid-config', `Hosted auth admin: \`visitorHostHeader\` ${problem}`);
    this.linkHost = validHost(options.linkHost);
    if (options.linkHost !== undefined && !this.linkHost) throw new ConfigError('hosted-auth/invalid-config', 'Hosted auth admin: `linkHost` is not a host name');
    this.fetcher = options.fetch ?? fetch;
    hideContents(this, '[HostedAuthAdmin]');
  }

  /** One page of users, oldest first. `total` is the count the service reports, when it does. */
  async listUsers(ctx: Context, options: { page?: number; perPage?: number } = {}): Promise<{ users: AdminUser[]; total: number | null; page: number; perPage: number }> {
    const page = options.page ?? 1;
    const perPage = options.perPage ?? 50;
    const { body, headers } = await this.request(ctx, 'GET', `/admin/users?page=${page}&per_page=${perPage}`);
    const users = z.object({ users: z.array(serviceUser) }).parse(body).users;
    const total = Number(headers.get('x-total-count'));
    return { users, total: Number.isFinite(total) && headers.has('x-total-count') ? total : null, page, perPage };
  }

  async getUser(ctx: Context, id: string): Promise<AdminUser> {
    return serviceUser.parse((await this.request(ctx, 'GET', `/admin/users/${userSegment(id)}`)).body);
  }

  async updateUser(ctx: Context, id: string, update: AdminUserUpdate): Promise<AdminUser> {
    const body = {
      email: update.email,
      phone: update.phone,
      password: update.password,
      email_confirm: update.emailConfirm,
      phone_confirm: update.phoneConfirm,
      user_metadata: update.userMetadata,
      app_metadata: update.appMetadata,
      ban_duration: update.banDuration,
    };
    return serviceUser.parse((await this.request(ctx, 'PUT', `/admin/users/${userSegment(id)}`, body)).body);
  }

  /** Deletes the user. `soft: true` keeps them at the service, unable to sign in. The app hears `user.deleted` either way. */
  async deleteUser(ctx: Context, id: string, options: { soft?: boolean } = {}): Promise<void> {
    await this.request(ctx, 'DELETE', `/admin/users/${userSegment(id)}`, { should_soft_delete: options.soft ?? false });
  }

  /** Makes the user and has the service email them an invitation. */
  async inviteUser(ctx: Context, input: { email: string; data?: Record<string, unknown>; redirectTo?: string; linkHost?: string }): Promise<AdminUser> {
    const query = input.redirectTo ? `?redirect_to=${encodeURIComponent(input.redirectTo)}` : '';
    return serviceUser.parse((await this.request(ctx, 'POST', `/invite${query}`, { email: input.email, data: input.data }, this.hostFor(ctx, input.linkHost))).body);
  }

  /** A sign-in, invitation, recovery or email-change link the app sends itself. Nothing is emailed. */
  async generateLink(ctx: Context, input: GenerateLinkInput): Promise<GeneratedLink> {
    const fields = {
      type: input.type,
      email: input.email,
      password: input.password,
      new_email: input.newEmail,
      data: input.data,
      redirect_to: input.redirectTo,
    };
    const { body } = await this.request(ctx, 'POST', '/admin/generate_link', fields, this.hostFor(ctx, input.linkHost));
    const link = generatedLink.parse(body);
    return {
      actionLink: link.action_link,
      emailOtp: link.email_otp ?? null,
      hashedToken: link.hashed_token ?? null,
      verificationType: link.verification_type ?? null,
      redirectTo: link.redirect_to ?? null,
      user: serviceUser.parse(link.user ?? body),
    };
  }

  /** The host a link is for: the call's, else the client's, else (with a header of the app's own) the request's. */
  private hostFor(ctx: Context, named: string | undefined): string | undefined {
    if (named === undefined) return this.linkHost ?? (isCustomHostHeader(this.hostHeader) ? contextHost(ctx, this.trusted) : undefined);
    const host = validHost(named);
    if (!host) throw new HostedAuthError('hosted-auth/invalid-input', '`linkHost` is not a host name', 400);
    return host;
  }

  /** `host` only for a call that makes a link. */
  private async request(ctx: Context, method: string, path: string, body?: unknown, host?: string): Promise<{ body: unknown; headers: Headers }> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.issuer}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.options.serverKey}`,
          accept: 'application/json',
          ...(host ? { [this.hostHeader]: host } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        // Never followed: the server key goes to the issuer and nowhere else
        redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(this.options.timeoutMs ?? 10_000), ...(hasSignal(ctx) ? [ctx.request.signal] : [])]),
      });
    } catch (error) {
      throw new HostedAuthError('hosted-auth/upstream-unavailable', 'The auth service could not be reached', 502, { reason: (error as Error).name });
    }
    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
    }
    if (response.ok) return { body: parsed ?? {}, headers: response.headers };
    throw toAdminError(response.status, parsed, method, path.split('?')[0]);
  }
}

/** A user's id as one path segment. `encodeURIComponent` leaves dots alone, and `..` would be another path. */
function userSegment(id: string): string {
  if (!id || id === '.' || id === '..') throw new HostedAuthError('hosted-auth/invalid-input', 'Not a user id', 400);
  return encodeURIComponent(id);
}

function hasSignal(ctx: Context): ctx is Context & { request: { signal: AbortSignal } } {
  const request = (ctx as { request?: { signal?: unknown } }).request;
  return request?.signal instanceof AbortSignal;
}

/** The service's `{ code, error_code, msg }` as a `HostedAuthError`. */
function toAdminError(status: number, body: unknown, method: string, path: string): HostedAuthError {
  const fields = (body ?? {}) as { error_code?: unknown; msg?: unknown; message?: unknown };
  const serviceCode = typeof fields.error_code === 'string' ? fields.error_code : undefined;
  const serviceMessage = typeof fields.msg === 'string' ? fields.msg : typeof fields.message === 'string' ? fields.message : undefined;
  const metadata = { status, serviceCode, operation: `${method} ${path}` };
  if (status === 404) return new HostedAuthError('hosted-auth/user-not-found', serviceMessage ?? 'No such user', 404, metadata);
  if (serviceCode && USER_EXISTS.has(serviceCode)) return new HostedAuthError('hosted-auth/user-exists', serviceMessage ?? 'A user with this address exists', 409, metadata);
  if (status === 400 || status === 422) return new HostedAuthError('hosted-auth/invalid-input', serviceMessage ?? 'The auth service refused the request', 400, metadata);
  if (serviceCode === 'host_not_allowed') return new HostedAuthError('hosted-auth/host-not-allowed', "The auth service doesn't allow the host this link would be for: allow it there, or name another with `linkHost`", 500, metadata);
  if (status === 401 || status === 403) return new HostedAuthError('hosted-auth/server-key-refused', 'The auth service refused the server key', 500, metadata);
  if (status === 429) return new HostedAuthError('hosted-auth/rate-limited', 'The auth service is rate limiting this app', 503, metadata);
  return new HostedAuthError('hosted-auth/upstream-failed', 'The auth service failed', 502, metadata);
}
