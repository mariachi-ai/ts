# @mariachi/auth-hosted-gotrue

## 0.4.0

### Minor Changes

- 3c6e48d: New: `@mariachi/auth-hosted-gotrue`, sign-in through a hosted, multi-tenant GoTrue-compatible auth
  service that gives each app its own issuer, keys and server key, served on the app's own origin.
  - `mountAuthProxy` serves the service at `/auth/v1/*` on the app's server: it adds the server key
    (in the header the service names, a required setting) and the visitor's address and host, worked out
    from the connection and the app's trusted proxies, drops whatever the visitor sent in their place,
    streams bodies both ways, passes redirects and `Set-Cookie` back as the app's own,
    never follows a redirect, and never forwards `/auth/v1/events` or the admin API. It checks the very
    URL it fetches, and refuses a path that a server could read as another one. `forwardedCookies` names
    the cookies that go on to the service.
  - The visitor's address and host go in `X-Forwarded-For` and `X-Forwarded-Host`, or in two headers the
    app names when a gateway on the way overwrites those (`X-Auth-Proxy-Client-IP` and
    `X-Auth-Proxy-Host`, say); `X-Forwarded-*` is then not sent. No address is sent when the visitor's
    can't be told.
  - `createHostedAuthVerifier` checks tokens on `@mariachi/auth-oidc`: ES256 only (HS256 and `none`
    refused before any key is read), a `kid` from the issuer's JWKS (read once more for an unknown
    one, then refused), `iss`, `aud`, `exp`, `nbf`.
  - `authUsersTable` keeps the app's `users` by `sub`: `authUsersMiddleware` makes the row the first
    time a verified token is seen and refuses deleted or banned users; `DrizzleAuthUserStore` and
    `MemoryAuthUserStore` pass one contract.
  - `AuthEventsController` receives the signed `user.created`, `user.updated` and `user.deleted`
    events at `POST /auth/v1/events` (Standard Webhooks, a five-minute window, the `webhook-id`
    recorded in the same transaction as the change, older versions ignored, deletes kept as
    tombstones).
  - `HostedAuthAdmin` lists, reads, updates, deletes and invites users and generates links with the
    server key. Invitations and links are made for the host the app names (`linkHost`); errors are `HostedAuthError`s with stable codes, and the key is never logged.
  - Settings through `@mariachi/config` (`registerHostedAuthConfig`): `AUTH_ISSUER`, `AUTH_AUDIENCE`,
    `AUTH_SERVER_KEY`, `AUTH_SERVER_KEY_HEADER`, `AUTH_VISITOR_ADDRESS_HEADER`,
    `AUTH_VISITOR_HOST_HEADER`, `AUTH_EVENTS_SECRET`, `AUTH_TRUSTED_PROXIES`, `AUTH_FORWARDED_COOKIES`.

  The docs have a new guide, `hosted-auth.md`, linked from `auth-and-providers.md` and `ai-guide.md`.

### Patch Changes

- 768c243: Hardening for requests to other services.
  - Ids: `pathSegment` (`@mariachi/core`) turns an id into one segment of a request's path. It
    percent-encodes it and refuses an empty id, `.` and `..` with a `ValidationError`
    (`validation/invalid-input`) before anything is sent. The clients use it wherever a value goes into a
    path; an ordinary id is sent as before.
  - Redirects: `providerRequest`, and the other calls that carry a credential, don't follow redirects. One
    is a failed call: `<integration>/redirected` from `providerRequest`, which isn't retried. If a base URL
    you set answers with a redirect, set the address it points to. Downloads of Zoom recordings and Google
    Drive files still follow theirs, and the credential isn't sent on to another origin.
    The AI adapters (Anthropic, OpenAI, Google) refuse one too, with `ai/redirected`: Anthropic's and
    Google's keys ride in headers fetch would carry to another origin. A Google Drive upload's resumable
    PUT isn't followed either.
  - `@mariachi/integrations/testing` has `localProvider`, a provider on a local port, and `assertPathId`, a
    check for an operation that puts an id in its path.

- Updated dependencies [3c6e48d]
- Updated dependencies [768c243]
  - @mariachi/core@0.4.0
  - @mariachi/auth@0.4.0
  - @mariachi/auth-oidc@0.4.0
  - @mariachi/communication@0.4.0
  - @mariachi/config@0.4.0
  - @mariachi/database@0.4.0
  - @mariachi/server@0.4.0
  - @mariachi/webhooks@0.4.0
