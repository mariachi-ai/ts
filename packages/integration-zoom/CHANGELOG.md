# @mariachi/integration-zoom

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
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

- 61eabb4: New: `@mariachi/integration-zoom`, Zoom for the app's own account through a Server-to-Server OAuth app (the token is fetched, kept and renewed by the client). Meetings (create, get, update, delete, list, with the host's start link kept out of every meeting and read fresh by `meetings.startUrl`), past meetings and participants, cloud recordings and transcripts with token-authenticated downloads, users, `zoomWebhookAuth` for `WebhookServer` (the `x-zm-signature` check and Zoom's endpoint validation), `transcriptFile`, and a fake for tests. Built from its `contract.json`.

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
