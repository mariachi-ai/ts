# @mariachi/integration-intercom

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
  - @mariachi/core@0.4.0
  - @mariachi/api-facade@0.4.0
  - @mariachi/integrations@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/api-facade@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- 52d6b6b: New: `@mariachi/integration-intercom`. The Messenger for a page (`widgetSnippet`, with a loader file to serve, and `intercomCsp()`), the signed-in user signed on the server as a Messenger JWT (`chatIdentity`), `upsertContact` and `trackEvent` (the surface the live-chat packages share), Intercom's contacts, companies, data events, conversations (search, reply and close as a teammate) and notes through the REST API at version 2.18, `intercomWebhookAuth` for `WebhookServer` (`X-Hub-Signature`, deduplicated on the notification's id), and a fake for tests. Built from its `contract.json`.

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
