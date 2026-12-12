# @mariachi/auth-hosted-gotrue

**Status: alpha.** Sign-in for an app whose users sign in through a hosted, multi-tenant
GoTrue-compatible auth service: a service that gives each app its own issuer, keys and server key,
and speaks GoTrue's API under that issuer. The app serves the service on its own origin, checks its
tokens, keeps its own `users` table and hears about every change to a user.

Guide, with the full wiring and what never to do: [hosted-auth.md](../core/docs/hosted-auth.md).

## What's in it

| Piece | Import | Job |
| --- | --- | --- |
| `registerHostedAuthConfig`, `useHostedAuthConfig` | `@mariachi/auth-hosted-gotrue` | The settings, through `@mariachi/config` |
| `createHostedAuthVerifier` | `@mariachi/auth-hosted-gotrue` | The token check for `bearerStrategy`: ES256 only, the issuer's own keys, `iss`, `aud`, `exp`, `nbf` |
| `mountAuthProxy` | `@mariachi/auth-hosted-gotrue/http` | `/auth/v1/*` on the app's server, forwarded to the issuer with the server key |
| `AuthEventsController` | `@mariachi/auth-hosted-gotrue/http` | `POST /auth/v1/events`: the service's signed `user.created`, `user.updated`, `user.deleted` |
| `authUsersMiddleware` | `@mariachi/auth-hosted-gotrue/http` | Makes the user's row the first time their token is seen; refuses deleted and banned users |
| `AuthUsers`, `registerAuthUserProcedures` | `@mariachi/auth-hosted-gotrue` | The users service and its procedures (`authUsers.get`, `.ensure`, `.applyEvent`) |
| `authUsersTable`, `authUserEventsTable` | `@mariachi/auth-hosted-gotrue/schema` | The `users` and `auth_user_events` tables |
| `DrizzleAuthUserStore` | `@mariachi/auth-hosted-gotrue/postgres` | Those tables in Postgres (`MemoryAuthUserStore` for tests) |
| `HostedAuthAdmin` | `@mariachi/auth-hosted-gotrue` | The admin API with the server key: list, get, update, delete, invite, generate a link |

## Settings

| Setting | Variable | |
| --- | --- | --- |
| `issuer` | `AUTH_ISSUER` | The app's issuer, as its tokens carry it in `iss`: `https://<service>/t/<tenant>` |
| `audience` | `AUTH_AUDIENCE` | The `aud` of its tokens: the app's tenant id |
| `serverKey` | `AUTH_SERVER_KEY` | Secret. Sent on every proxied request and to the admin API |
| `serverKeyHeader` | `AUTH_SERVER_KEY_HEADER` | The header the service reads the server key from on proxied requests. Required: the service names it |
| `visitorAddressHeader` | `AUTH_VISITOR_ADDRESS_HEADER` | Optional. The header the visitor's address goes in. Default `X-Forwarded-For` |
| `visitorHostHeader` | `AUTH_VISITOR_HOST_HEADER` | Optional. The header the host they asked for goes in. Default `X-Forwarded-Host` |
| `eventsSecret` | `AUTH_EVENTS_SECRET` | Secret. `whsec_<base64>`, signs the user events |
| `trustedProxies` | `AUTH_TRUSTED_PROXIES` | Optional. The app's own load balancers, comma-separated addresses or CIDR ranges |
| `forwardedCookies` | `AUTH_FORWARDED_COOKIES` | Optional. The cookies that go on to the service, comma-separated names or prefixes (`sb-*`). Default all |

If a gateway between the app and the service overwrites `X-Forwarded-For` and `X-Forwarded-Host`, name
headers of your own that the service reads instead. Set both or neither; `X-Forwarded-*` is then not
sent:

```bash
AUTH_SERVER_KEY_HEADER=X-Auth-Proxy-Key
AUTH_VISITOR_ADDRESS_HEADER=X-Auth-Proxy-Client-IP
AUTH_VISITOR_HOST_HEADER=X-Auth-Proxy-Host
```

## Why the name

`auth-gotrue` verifies tokens from a GoTrue you run or from Supabase, served wherever it is. This
package is for a *hosted* GoTrue-compatible service shared by many apps, where each app has its own
issuer and a server key, and the app itself serves the service under `/auth/v1` so that cookies and
passkeys belong to the app's domain. It builds on `@mariachi/auth-oidc` for the token check.

## Tests

`pnpm test` runs everything against a fake issuer on 127.0.0.1 that publishes a JWKS of a P-256 key
made in the test. `pnpm test:integration` runs the users store contract against Postgres
(Testcontainers, or `DATABASE_URL`).
