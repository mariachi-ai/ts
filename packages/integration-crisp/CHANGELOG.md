# @mariachi/integration-crisp

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
  - @mariachi/core@0.4.0
  - @mariachi/api-facade@0.4.0
  - @mariachi/integrations@0.4.0
  - @mariachi/server@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/api-facade@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/server@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- 2096969: `@mariachi/integration-crisp`: Crisp live chat, from its contract. `chatIdentity` signs the signed-in user's email for Crisp's identity verification and derives a session token only the server can, and `widgetSnippet` puts the widget in a page through a loader the package ships (`./crisp.js`), with `crispCsp` for Crisp's origins. `upsertContact` and `trackEvent` keep people profiles and their timeline, `people.*` and `conversations.*` cover profiles, data, events, and reading, answering and resolving conversations, all through `providerRequest`. `crispWebhookAuth` checks a plugin's signed web hooks (`[timestamp;body]`, HMAC-SHA256) and `crispWebsiteHookAuth` a website hook's key; a fake and signed deliveries for apps' tests.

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
  - @mariachi/server@0.2.0
