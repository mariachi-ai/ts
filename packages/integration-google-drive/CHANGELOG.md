# @mariachi/integration-google-drive

## 0.4.0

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
  - @mariachi/integrations@0.4.0
  - @mariachi/server@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/server@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- 841f9a3: New `@mariachi/integration-google-drive`: Google Drive's files from one client, either the app's own Drive through a service account (a JWT signed with `jose` and exchanged for a cached access token; a shared drive or domain-wide delegation for storage) or each user's Drive through an `accessToken(ctx)` function the app supplies. It lists files with a query builder that escapes its values (`driveQuery`), reads metadata, downloads, exports Google Docs and Sheets (PDF, CSV…), uploads (multipart up to 5 MB, resumable above), creates folders, moves, trashes, deletes and shares, and pages through `all`. Changes are watched through push channels (`channels.start` / `stop`, `channelNeedsRenewal` for the renewal job), received with `googleDriveChannelAuth` comparing `X-Goog-Channel-Token` in constant time, and read with `changes.since` from a stored page token. Every call goes through `callProvider`; Drive's 403 rate limits are read by reason and retried. A fake and a notification builder are in `/testing`.

### Patch Changes

- Updated dependencies [a35a42c]
- Updated dependencies [fb0b344]
- Updated dependencies [c429582]
- Updated dependencies [a162135]
- Updated dependencies [1f0dd86]
- Updated dependencies [df5679e]
- Updated dependencies [72a1580]
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0
  - @mariachi/webhooks@0.2.0
  - @mariachi/server@0.2.0
