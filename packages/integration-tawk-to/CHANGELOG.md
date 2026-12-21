# @mariachi/integration-tawk-to

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
- Updated dependencies [768c243]
  - @mariachi/core@0.4.0
  - @mariachi/integrations@0.4.0
  - @mariachi/api-facade@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/api-facade@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- a3fa4dd: Add `@mariachi/integration-tawk-to`, Tawk.to live chat for an app's pages: `createTawkTo` signs the signed-in user for Secure Mode (`chatIdentity`, the hex HMAC-SHA256 of their id with the JavaScript API key) and renders the widget (`widgetSnippet`), whose loader ships as the static file `@mariachi/integration-tawk-to/tawk-to.js` (no inline script) and signs the user in with `Tawk_API.login`, with `window.tawkTo.addEvent`, `logout` and `onLoad` for the page's own scripts; `tawkToCsp()` adds the hosts Tawk.to lists to a page's policy. Tawk.to has no server API, so `upsertContact` and `trackEvent` fail with `tawk-to/not-supported`. Webhooks (`chat:start`, `chat:end`, `chat:transcript_created`, `ticket:create`) are checked with `tawkToWebhookAuth` (HMAC-SHA1 of the raw body in `X-Tawk-Signature`) and read with `TawkToWebhookBody`.

### Patch Changes

- Updated dependencies [a35a42c]
- Updated dependencies [fb0b344]
- Updated dependencies [c429582]
- Updated dependencies [a3d1ba6]
- Updated dependencies [a162135]
- Updated dependencies [1f0dd86]
- Updated dependencies [df5679e]
- Updated dependencies [72a1580]
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0
  - @mariachi/api-facade@0.2.0
  - @mariachi/webhooks@0.2.0
