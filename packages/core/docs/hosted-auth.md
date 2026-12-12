# Hosted sign-in (GoTrue-compatible)

`@mariachi/auth-hosted-gotrue` is the one way to sign users in through a **hosted, multi-tenant
GoTrue-compatible auth service**: a service that gives each app its own issuer, signing keys and
server key, and serves GoTrue's API (`/signup`, `/token`, `/user`, `/otp`, `/verify`, `/recover`,
`/logout`, `/authorize`, `/callback`, `/factors`, ...) under that issuer. Use
[`@mariachi/auth-gotrue`](./auth-and-providers.md) instead for a GoTrue you run yourself or a
Supabase project.

## What the app gets

```mermaid
flowchart LR
  Browser -->|"/auth/v1/token, /authorize, ..."| Proxy
  Browser -->|"/api/... Bearer token"| API
  subgraph App["the app's own origin"]
    Proxy["mountAuthProxy"]
    API["API routes"] --> MW["authUsersMiddleware"] --> Users[(users)]
    Events["AuthEventsController<br/>POST /auth/v1/events"] --> Users
  end
  Proxy -->|"+ server key, the visitor's address and host"| Service["auth service<br/>issuer/..."]
  Service -->|"signed user.* events"| Events
```

1. **The same-origin proxy.** The browser talks to `/auth/v1/*` on the app's own origin; the app
   forwards each request to `<issuer>/*` with its server key. So the session's cookies are the
   app's first-party cookies, and a passkey is bound to the app's domain, not the service's.
2. **The token check.** API routes take `Authorization: Bearer <access token>`, verified with
   ES256 against the issuer's published keys.
3. **The users table.** The app keeps its own `users`, keyed by the token's `sub`: a row is made
   the first time a verified token is seen.
4. **The events.** The service tells the app about every `user.created`, `user.updated` and
   `user.deleted`, signed (Standard Webhooks), at `POST /auth/v1/events`.
5. **The admin client.** `HostedAuthAdmin` lists, reads, changes, deletes and invites users, and
   makes sign-in links, with the server key.

## Settings

Register the section in `src/config.ts`, before `loadConfig()`. Every setting is required but the
two visitor headers, `trustedProxies` and `forwardedCookies`; a missing or malformed one stops the boot with `config/invalid`.

```ts
// src/config.ts
import { registerHostedAuthConfig } from '@mariachi/auth-hosted-gotrue';
registerHostedAuthConfig();
```

| Setting | Variable | What it is |
| --- | --- | --- |
| `issuer` | `AUTH_ISSUER` | The app's issuer, exactly as its tokens carry it in `iss` (no trailing slash): `https://<service>/t/<tenant>`. `https://` only; `http://` on localhost. |
| `audience` | `AUTH_AUDIENCE` | The `aud` its tokens carry: the app's tenant id at the service. |
| `serverKey` | `AUTH_SERVER_KEY` | The app's server key. A secret: shown as `[REDACTED]` when the config is logged. |
| `serverKeyHeader` | `AUTH_SERVER_KEY_HEADER` | The header the service reads the server key from on proxied requests, as the service documents it. No default: the name is the service's. |
| `visitorAddressHeader` | `AUTH_VISITOR_ADDRESS_HEADER` | The header the service reads the visitor's address from. Default `X-Forwarded-For`. |
| `visitorHostHeader` | `AUTH_VISITOR_HOST_HEADER` | The header the service reads the host they asked for from. Default `X-Forwarded-Host`. Set both of these or neither. |
| `eventsSecret` | `AUTH_EVENTS_SECRET` | `whsec_<base64>`: the secret the events are signed with. A secret. Several joined by `\|` while one is rotated. |
| `trustedProxies` | `AUTH_TRUSTED_PROXIES` | The app's own load balancers and reverse proxies, comma-separated addresses or CIDR ranges (`10.0.0.0/8`). Empty by default: the visitor is the connection's address. `/0` is refused. |
| `forwardedCookies` | `AUTH_FORWARDED_COOKIES` | The visitor's cookies that go on to the service, comma-separated: names, or prefixes ending in `*` (`sb-*`). Unset: all of them, the app's own session cookies included. |

Read them with `useHostedAuthConfig()`. The settings object fits every piece below as it is.

A platform that reaches the app through a tunnel of its own on the same machine makes every connection
come from `127.0.0.1`. List `127.0.0.1` alone then, not a range, and only where nothing but that tunnel
connects from there and the tunnel sets `X-Forwarded-For` itself.

### When a gateway overwrites `X-Forwarded-*`

Some hosting gateways between the app and the service put their own values in `X-Forwarded-For` and
`X-Forwarded-Host`. The service then sees the app server's address for every visitor, and the wrong
host. If the service reads other headers for the two, name them:

```bash
AUTH_SERVER_KEY_HEADER=X-Auth-Proxy-Key
AUTH_VISITOR_ADDRESS_HEADER=X-Auth-Proxy-Client-IP
AUTH_VISITOR_HOST_HEADER=X-Auth-Proxy-Host
```

`X-Forwarded-*` is then not sent, so the service never has two accounts of one visitor. The boot
stops if only one of the two visitor headers is named, if two of the three names are the same, or if
a name is one the proxy sets, drops or passes on itself (`Authorization`, `Cookie`, `Host`,
`X-Real-IP`, `Content-Type`, ...).

## Wiring

```ts
// src/schema/users.ts — then `mariachi db generate --name users`
export { authUsersTable, authUserEventsTable } from '@mariachi/auth-hosted-gotrue/schema';

// src/services/index.ts — the service layer
import { AuthUsers, registerAuthUserProcedures } from '@mariachi/auth-hosted-gotrue';
import { DrizzleAuthUserStore } from '@mariachi/auth-hosted-gotrue/postgres';

registerAuthUserProcedures(communication, new AuthUsers(new DrizzleAuthUserStore(database.db)));

// src/app.ts — the composition root, after the services
import { withPersonalTenants } from '@mariachi/auth';
import { bearerStrategy } from '@mariachi/api-facade';
import { createHostedAuthVerifier, HostedAuthAdmin, useHostedAuthConfig } from '@mariachi/auth-hosted-gotrue';
import { AuthEventsController, authUsersMiddleware, mountAuthProxy } from '@mariachi/auth-hosted-gotrue/http';

const auth = useHostedAuthConfig();
const verifier = withPersonalTenants(createHostedAuthVerifier(auth), { namespace: 'main' });

api
  .withAuthStrategy('session', bearerStrategy(verifier))
  .withAuth('session')
  .withMiddleware(authUsersMiddleware(communication, auth))
  .registerController(new AuthEventsController(communication, auth));
mountAuthProxy(api, auth);

// Server-side only: give it to the services that need it
const admin = new HostedAuthAdmin(auth);
```

In the browser, point any GoTrue client at the app's own origin: `<app origin>/auth/v1`. Never at
the service's URL.

`withPersonalTenants` gives a user who is in no organization a tenant of their own; leave it out
only if every token names an organization (`tenantClaim`, default `org_id`, set by the service).

## The proxy

`mountAuthProxy(api, auth)` adds `/auth/v1/*` (every method) on the API server's root, outside
its `/api` prefix, and forwards `/auth/v1/<path>?<query>` to `<issuer>/<path>?<query>`:

- **Adds** the server key in `serverKeyHeader`, the visitor's address in `visitorAddressHeader`
  (`X-Forwarded-For`) and the host they asked for in `visitorHostHeader` (`X-Forwarded-Host`). The
  service trusts those two only with the server key, and rate-limits by that address.
- **Drops** whatever the visitor sent in those three headers, in any case and any number, and in
  `X-Forwarded-*`, `X-Auth-Proxy-*`, `Forwarded`, `X-Real-IP` and the like, `X-JWT-AUD`, hop-by-hop
  headers and `Host`.
- **The visitor's address** is the connection's, unless the connection comes from one of
  `trustedProxies`: then the address that proxy appended to `X-Forwarded-For`, walking right to
  left while each hop is trusted. It is always one address, never a list. When it can't be told
  (a trusted proxy that sent no usable `X-Forwarded-For`, a connection with no address), no address
  is sent: the trusted proxy's own would put every visitor behind it under one rate limit. A warning
  is logged then, at most once a minute, because a setting is wrong. The host
  is the trusted proxy's last `X-Forwarded-Host`, else `Host`.
- **Streams** bodies both ways, up to 1 MiB in (`bodyLimitBytes`; 413 above it), and passes the
  status, headers, redirects and every `Set-Cookie` back. A `Location` into the issuer becomes
  `/auth/v1/...`; a `Set-Cookie` loses its `Domain` and has a `Path` under the issuer moved under
  `/auth/v1`.
- **Never follows a redirect**: the server key and the visitor's cookies and credentials go to the
  issuer, over `https://`, and nowhere else. The key isn't passed back either, should the service
  echo its header.
- **Never forwards** `/auth/v1/events` (the receiver below) or the admin API (`/admin/*`,
  `/invite`, `/generate_link`): 404, in any case or encoding.
- **Checks the URL it fetches.** The upstream URL is built and parsed first, and the request is
  refused with 400 unless that URL's path is the one the visitor sent, under the issuer, and made of
  plain segments once decoded (letters, digits and `. _ ~ : @ + -`). So `..`, `//`, `\`, `#`, `;`,
  an encoded slash and double encoding never reach the service. One slash may end a path.
- **The service down** or slower than 30 s (`timeoutMs`) is 502, `hosted-auth/upstream-unavailable`.

The proxy is a raw Fastify route (it streams the request), so the API's authentication,
validation and rate limits don't apply to it. That's right for sign-in: the service checks and
rate-limits every request itself.

## The token check

`createHostedAuthVerifier(auth)` is an `AuthProvider` built on `@mariachi/auth-oidc`:

- **ES256 only.** A token whose header says anything else (HS256, `none`, RS256) or names no `kid`
  is refused before a key is looked at.
- **The issuer's own keys**, read from `<issuer>/.well-known/jwks.json` and cached 60 s. A `kid`
  that isn't there makes the keys be read once more, for a rotation, at most once per
  `jwksCooldownMs` (5 s); still unknown, the token is refused.
- **`iss`** must be the issuer exactly, **`aud`** the app's tenant id, and **`exp`** and **`nbf`**
  hold (5 s of clock skew).

| `ResolvedIdentity` | From |
| --- | --- |
| `userId` | `sub` |
| `tenantId` | `org_id` (`tenantClaim`), else empty: use `withPersonalTenants` |
| `sessionId` | `session_id` |
| `roles` | `role`, `roles` |
| `claims` | the whole payload: `email`, `phone`, `aal`, `amr`, `is_anonymous`, `app_metadata`, `user_metadata` |

Any failure is `auth/invalid-token` (401).

## The users table

`authUsersTable` is the app's `users` table, keyed by the token's `sub` (`text`). It is not
tenant-scoped: one person can be in several tenants. Join on `users.id` from anything a user owns.

| Column | From |
| --- | --- |
| `id` | `sub` |
| `email`, `phone` | the first token, then the events |
| `email_verified`, `phone_verified` | the events: the service's word, never `user_metadata` |
| `providers`, `user_metadata`, `app_metadata`, `banned_until`, `last_sign_in_at` | the events |
| `service_created_at`, `service_updated_at` | the events' `created_at`, `updated_at` |
| `created_at`, `updated_at` | this row |
| `deleted_at` | `user.deleted` |

`authUsersMiddleware` calls `authUsers.ensure` on every request whose identity came from this
issuer: one indexed read, and an insert (`ON CONFLICT DO NOTHING`) the first time. It never
changes an existing row: the events do that. It refuses a user the service has deleted
(`auth/user-deleted`) or banned until later (`auth/user-banned`), though their token is still
valid. Read a user with `this.call(ctx, 'authUsers.get', { id })`.

## The events

`AuthEventsController` takes `POST /auth/v1/events` on the API server (no auth strategy, no rate
limit: the signature is what lets a delivery in):

1. Verifies the Standard Webhooks signature (`webhook-id`, `webhook-timestamp`,
   `webhook-signature`) over the raw body with the events secret, and that the timestamp is within
   5 minutes either way. Otherwise 401, `webhooks/unauthorized`.
2. Parses the body and checks its `issuer`. Otherwise 400, `webhooks/invalid-payload`.
3. Calls `authUsers.applyEvent`, which records the `webhook-id` and applies the change in one
   transaction. A redelivered id is `duplicate` and changes nothing. Ids are kept two days (the
   service retries for one).
4. Answers 200 `{ ok: true, outcome }` once that is committed. Anything else is retried by the
   service.

| Event | Change |
| --- | --- |
| `user.created` | Upsert by id: a row a token already made gets the full record. |
| `user.updated` | The same upsert. It applies only when its `updated_at` isn't older than the row's: a late delivery of an older version is `stale` and changes nothing. |
| `user.deleted` | **Marked deleted, not removed** (Mariachi's soft delete): `deleted_at` is set and the row is emptied (email, phone, metadata, providers). The row stays as a tombstone, so a late `user.created` or `user.updated`, or a token that hasn't expired, can't bring the user back. Delete the rows of their own data in your services; purge tombstones yourself if you must. |

## The admin client

```ts
const admin = new HostedAuthAdmin(auth);
const { users, total } = await admin.listUsers(ctx, { page: 1, perPage: 50 });
await admin.updateUser(ctx, userId, { appMetadata: { plan: 'pro' } });   // the event updates `users`
await admin.updateUser(ctx, userId, { banDuration: '24h' });              // 'none' lifts it
await admin.inviteUser(ctx, { email, redirectTo: 'https://app.example.com/welcome' });
const link = await admin.generateLink(ctx, { type: 'magiclink', email });  // link.actionLink: treat it as a password
await admin.deleteUser(ctx, userId);
```

Every call sends `Authorization: Bearer <server key>` to `<issuer>/admin/...` (`/invite` for
invitations), and never follows a redirect. The visitor's address is never sent: the caller is the
app's server.

**Only `inviteUser` and `generateLink` send a host**, in `visitorHostHeader`, because a link is for one.
It's the call's `linkHost`, else the client's. With neither, and a `visitorHostHeader` of your own, it's
the host of the request the app is answering (the call's `ctx`), worked out as the proxy does; otherwise
none is sent. Name it when a job makes links, or a page on a domain the service doesn't allow:

```ts
const admin = new HostedAuthAdmin({ ...auth, linkHost: 'app.example.com' });
await admin.inviteUser(ctx, { email, linkHost: 'eu.example.com' });         // for this call only
```

A failed call is a `HostedAuthError`:

| Code | Status | When |
| --- | --- | --- |
| `hosted-auth/user-not-found` | 404 | No such user |
| `hosted-auth/user-exists` | 409 | The email or phone is taken |
| `hosted-auth/invalid-input` | 400 | The service refused the input; its `error_code` is `metadata.serviceCode` |
| `hosted-auth/server-key-refused` | 500 | The server key is wrong: a configuration fault |
| `hosted-auth/host-not-allowed` | 500 | The service doesn't allow the host a link would be for: allow it there, or name another with `linkHost` |
| `hosted-auth/rate-limited` | 503 | The service is rate limiting the app |
| `hosted-auth/upstream-failed` | 502 | Any other failure of the service |
| `hosted-auth/upstream-unavailable` | 502 | The service can't be reached |

The client logs as `[HostedAuthAdmin]`, and no error carries the key.

## Never

- **Never send the server key to a browser**, put it in a client bundle, or log it. It goes in
  `AUTH_SERVER_KEY` and nowhere else.
- **Never point the browser at the service's URL.** Always `/auth/v1` on the app's origin:
  otherwise cookies are third-party and passkeys belong to the wrong domain.
- **Never accept another algorithm or a shared JWT secret.** The verifier is ES256 against the
  issuer's keys, and has no option to change that.
- **Never key users by email.** Key them by `sub`; an address changes and can be reused.
- **Never trust `user_metadata`** (the user writes it) for access. Use `app_metadata`, which only
  the server writes, and `email_verified` from the events.
- **Never write the service's fields in `users` yourself.** Change a user with `HostedAuthAdmin`;
  the event brings the change back.
- **Never hard-delete a `users` row on `user.deleted`**, and never export `usersTable` from
  `@mariachi/database` beside `authUsersTable`: both are named `users`.
- **Never put the events route behind an auth strategy, a rate limit or a body parser of your
  own**, and never read its body before the signature is checked.
- **Never list a range you don't control in `AUTH_TRUSTED_PROXIES`** (`0.0.0.0/0`): anyone
  could then choose the address the service rate-limits them by. Nor a proxy that passes on the
  `X-Forwarded-Host` a visitor sent: have it set or remove that header.
- **Never let the service believe the visitor headers without the key**, nor read them from two sets
  of names at once: the set it reads goes with the header the key came in.
