import type { IncomingHttpHeaders } from 'node:http';
import { Readable, Transform } from 'node:stream';
import type { FastifyAdapter } from '@mariachi/api-facade';
import { hideContents } from '@mariachi/config';
import type { RequestContext } from '@mariachi/server';
import { HostedAuthError } from '../errors';
import { assertServerKey, comparableName, HOP_BY_HOP, isDroppedRequestHeader, resolveHeaderNames } from '../headers';
import { normalizeIssuer } from '../issuer';
import { TrustedProxies, visitorAddress, visitorHost } from './client-address';

/** Where the auth service is served on the app's own origin. */
export const AUTH_PATH = '/auth/v1';

/** Paths under `AUTH_PATH` that are never forwarded: the events receiver, and the admin API, which only the app's server calls. */
const NOT_PROXIED = /^\/(events|admin|invite|generate_link)(\/|$)/i;

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

export interface AuthProxyOptions {
  /** The app's issuer (`AUTH_ISSUER`): requests to `/auth/v1/<path>` go to `<issuer>/<path>`. */
  issuer: string;
  /** The app's server key (`AUTH_SERVER_KEY`), added to every forwarded request. */
  serverKey: string;
  /** The header it goes in (`AUTH_SERVER_KEY_HEADER`). */
  serverKeyHeader: string;
  /**
   * The header the visitor's address goes in (`AUTH_VISITOR_ADDRESS_HEADER`). Default
   * `X-Forwarded-For`. Name another, with `visitorHostHeader`, when something between the app and
   * the service overwrites `X-Forwarded-*`; those are then not sent at all.
   */
  visitorAddressHeader?: string;
  /** The header the host the visitor asked for goes in (`AUTH_VISITOR_HOST_HEADER`). Default `X-Forwarded-Host`. */
  visitorHostHeader?: string;
  /** The app's own reverse proxies (`AUTH_TRUSTED_PROXIES`): addresses or CIDR ranges. Default none. */
  trustedProxies?: readonly string[];
  /** The largest request body forwarded, in bytes. Default 1 MiB. */
  bodyLimitBytes?: number;
  /** How long the service has to answer, in ms. Default 30 000. */
  timeoutMs?: number;
  /** The `fetch` to call the service with (tests). */
  fetch?: typeof fetch;
}

/** The request as the proxy needs it: Node's, so the body can be streamed. */
export interface ProxiedRequest {
  method: string;
  /** The path and query as the visitor sent them, `AUTH_PATH` included. */
  url: string;
  headers: IncomingHttpHeaders;
  /** The address the connection comes from. */
  peer: string;
  body: Readable;
  signal?: AbortSignal;
}

/** What to send back. */
export interface ProxiedResponse {
  status: number;
  headers: Record<string, string>;
  setCookies: string[];
  body: Readable | null;
}

/**
 * The part of `/auth/v1/<path>` to forward, checked: a path the proxy forwards, which can't climb
 * out of the issuer (`..`, an encoded `/` or `\`) once the service decodes it. Throws otherwise.
 */
export function forwardedPath(url: string): { path: string; query: string } {
  const queryAt = url.indexOf('?');
  const pathname = queryAt === -1 ? url : url.slice(0, queryAt);
  const query = queryAt === -1 ? '' : url.slice(queryAt);
  if (!pathname.startsWith(`${AUTH_PATH}/`) && pathname !== AUTH_PATH) throw new HostedAuthError('hosted-auth/route-not-found', 'Not an auth path', 404);
  const path = pathname.slice(AUTH_PATH.length) || '/';
  const decoded: string[] = [];
  for (const segment of path.split('/').slice(1)) {
    let value: string;
    try {
      value = decodeURIComponent(segment);
    } catch {
      throw new HostedAuthError('hosted-auth/invalid-path', 'The path is not valid', 400);
    }
    if (value === '.' || value === '..' || /[/\\\0]/.test(value)) throw new HostedAuthError('hosted-auth/invalid-path', 'The path is not valid', 400);
    decoded.push(value);
  }
  // Checked as the service will route it: decoded
  if (NOT_PROXIED.test(`/${decoded.join('/')}`)) throw new HostedAuthError('hosted-auth/route-not-found', 'This path is not served here', 404);
  return { path, query };
}

/** A `Location` that points into the issuer points into `/auth/v1` instead, so the browser stays on the app's origin. */
export function rewriteLocation(location: string, issuer: string): string {
  const issuerPath = new URL(issuer).pathname.replace(/\/+$/, '');
  if (location === issuer || location.startsWith(`${issuer}/`) || location.startsWith(`${issuer}?`)) return AUTH_PATH + location.slice(issuer.length);
  if (issuerPath && (location === issuerPath || location.startsWith(`${issuerPath}/`) || location.startsWith(`${issuerPath}?`))) {
    return AUTH_PATH + location.slice(issuerPath.length);
  }
  return location;
}

/**
 * A cookie the service sets becomes the app's own: no `Domain` (a host-only cookie of the app's
 * origin), and a `Path` under the issuer's path is moved under `/auth/v1`.
 */
export function rewriteSetCookie(cookie: string, issuer: string): string {
  const issuerPath = new URL(issuer).pathname.replace(/\/+$/, '');
  const [pair, ...attributes] = cookie.split(';');
  const kept: string[] = [pair.trim()];
  for (const attribute of attributes) {
    const trimmed = attribute.trim();
    if (!trimmed) continue;
    const name = trimmed.split('=')[0].trim().toLowerCase();
    if (name === 'domain') continue;
    if (name === 'path') {
      const value = trimmed.slice(trimmed.indexOf('=') + 1).trim();
      if (issuerPath && (value === issuerPath || value.startsWith(`${issuerPath}/`))) {
        kept.push(`Path=${AUTH_PATH}${value.slice(issuerPath.length)}`);
        continue;
      }
    }
    kept.push(trimmed);
  }
  return kept.join('; ');
}

/** Counts the bytes going through and fails the stream past the limit. */
function limited(limit: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      seen += chunk.length;
      if (seen > limit) callback(new HostedAuthError('hosted-auth/body-too-large', 'Request body too large', 413));
      else callback(null, chunk);
    },
  });
}

/**
 * The same-origin proxy to the auth service. `handle` forwards one request; `mountAuthProxy`
 * puts it on the app's server.
 */
export class AuthProxy {
  private readonly issuer: string;
  private readonly trusted: TrustedProxies;
  private readonly names: ReturnType<typeof resolveHeaderNames>;
  /** The three names as `comparableName` gives them. */
  private readonly own: ReadonlySet<string>;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: AuthProxyOptions) {
    this.issuer = normalizeIssuer(options.issuer);
    assertServerKey(options.serverKey, 'Hosted auth proxy');
    this.names = resolveHeaderNames(options, 'Hosted auth proxy');
    this.own = new Set(Object.values(this.names));
    this.trusted = new TrustedProxies(options.trustedProxies ?? []);
    this.fetcher = options.fetch ?? fetch;
    // Logged or serialised, it never shows the server key
    hideContents(this, '[AuthProxy]');
  }

  /**
   * The headers sent to the service: the visitor's, less the ones they may not choose, plus the
   * server key and who the visitor is. Every copy of the proxy's own three is dropped first: beside
   * a valid key, the service would believe a forged one. With no address to give, none is sent.
   */
  upstreamHeaders(request: Pick<ProxiedRequest, 'headers' | 'peer'>): Headers {
    const connectionListed = new Set(
      String(request.headers.connection ?? '')
        .split(',')
        .map((name) => comparableName(name.trim()))
        .filter(Boolean),
    );
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      const comparable = comparableName(name);
      if (value === undefined || isDroppedRequestHeader(comparable) || this.own.has(comparable) || connectionListed.has(comparable)) continue;
      for (const entry of Array.isArray(value) ? value : [value]) headers.append(name, entry);
    }
    const host = visitorHost(request.peer, request.headers, this.trusted);
    if (!host) throw new HostedAuthError('hosted-auth/invalid-path', 'The request names no valid host', 400);
    headers.set(this.names.serverKey, this.options.serverKey);
    const address = visitorAddress(request.peer, request.headers['x-forwarded-for'], this.trusted);
    if (address) headers.set(this.names.visitorAddress, address);
    headers.set(this.names.visitorHost, host);
    // Bodies pass through as they are: nothing is decoded on the way
    headers.set('accept-encoding', 'identity');
    return headers;
  }

  /** Forwards one request to the service and returns its answer, body unread. */
  async handle(request: ProxiedRequest): Promise<ProxiedResponse> {
    const { path, query } = forwardedPath(request.url);
    const headers = this.upstreamHeaders(request);
    const method = request.method.toUpperCase();
    const contentLength = Number(request.headers['content-length'] ?? 0);
    const limit = this.options.bodyLimitBytes ?? 1024 * 1024;
    if (contentLength > limit) throw new HostedAuthError('hosted-auth/body-too-large', 'Request body too large', 413);
    const hasBody = method !== 'GET' && method !== 'HEAD' && (contentLength > 0 || request.headers['transfer-encoding'] !== undefined);

    let overLimit: HostedAuthError | undefined;
    let body: Readable | undefined;
    if (hasBody) {
      body = request.body.pipe(limited(limit));
      body.once('error', (error) => {
        if (error instanceof HostedAuthError) overLimit = error;
      });
    }

    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 30_000);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await this.fetcher(`${this.issuer}${path}${query}`, {
        method,
        headers,
        body: body as unknown as RequestInit['body'],
        // A redirect goes back to the browser, never followed here: `fetch` would take the server
        // key and the visitor's cookies along, custom headers even to another origin
        redirect: 'manual',
        signal,
        ...(body ? { duplex: 'half' } : {}),
      } as RequestInit);
    } catch (error) {
      if (overLimit) throw overLimit;
      if (error instanceof HostedAuthError) throw error;
      throw new HostedAuthError('hosted-auth/upstream-unavailable', 'The auth service could not be reached', 502, {
        reason: timeout.aborted ? 'timeout' : (error as Error).name,
      });
    }

    const decoded = response.headers.has('content-encoding');
    const out: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      // Nor the proxy's own headers, should the service echo them: one is the server key
      if (name === 'set-cookie' || HOP_BY_HOP.has(name) || this.own.has(name)) return;
      // fetch decodes a compressed body, so its encoding and length no longer describe it
      if (decoded && (name === 'content-encoding' || name === 'content-length')) return;
      out[name] = name === 'location' ? rewriteLocation(value, this.issuer) : value;
    });
    return {
      status: response.status,
      headers: out,
      setCookies: response.headers.getSetCookie().map((cookie) => rewriteSetCookie(cookie, this.issuer)),
      body: response.body && method !== 'HEAD' ? Readable.fromWeb(response.body as import('node:stream/web').ReadableStream) : null,
    };
  }
}

type Configure = Parameters<FastifyAdapter['configure']>[0];
type Fastify = Parameters<Configure>[0];

/**
 * Serves the auth service on the app's own origin: every method on `/auth/v1/*` goes to
 * `<issuer>/*`, except `/auth/v1/events` (the events receiver, `AuthEventsController`) and the
 * admin API (`/admin`, `/invite`, `/generate_link`), which answer 404 here.
 *
 * - Adds the server key in `serverKeyHeader`, and the visitor's address and host in
 *   `visitorAddressHeader` and `visitorHostHeader` (default `X-Forwarded-For` and
 *   `X-Forwarded-Host`), worked out from the connection and `trustedProxies`; whatever the visitor
 *   sent in those is dropped. No address is sent when it can't be told.
 * - Streams bodies both ways, passes the status, redirects (`Location`, rewritten into
 *   `/auth/v1` when it points at the issuer) and `Set-Cookie` (made host-only), so the session's
 *   cookies and a passkey belong to the app's own domain.
 * - Never follows a redirect: the server key and the visitor's cookies go to the issuer and nowhere
 *   else.
 *
 * The route is added on the Fastify instance (`api.configure`), because it streams the raw
 * request: the API's authentication, validation and rate limits don't apply to it. The service
 * rate-limits by the visitor's address, which is why that address must be right.
 */
export function mountAuthProxy(api: Pick<FastifyAdapter, 'configure'>, options: AuthProxyOptions): AuthProxy {
  const proxy = new AuthProxy(options);
  api.configure((fastify: Fastify) => {
    fastify.register(async (scope) => {
      // Bodies are streamed to the service as they come, not parsed
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser('*', (_request, _payload, done) => done(null, undefined));
      scope.route({
        method: [...METHODS],
        url: `${AUTH_PATH}/*`,
        handler: async (request, reply) => {
          const serverCtx = (request as { serverCtx?: RequestContext }).serverCtx;
          const answer = await proxy.handle({
            method: request.method,
            url: request.url,
            headers: request.headers,
            peer: request.raw.socket.remoteAddress ?? '',
            body: request.raw,
            signal: serverCtx?.signal,
          });
          reply.status(answer.status);
          for (const [name, value] of Object.entries(answer.headers)) reply.header(name, value);
          if (answer.setCookies.length > 0) reply.header('set-cookie', answer.setCookies);
          if (!answer.body) return reply.send();
          answer.body.once('error', (error) => serverCtx?.logger.warn({ err: error }, 'auth proxy: the response stream failed'));
          return reply.send(answer.body);
        },
      });
    });
  });
  return proxy;
}
