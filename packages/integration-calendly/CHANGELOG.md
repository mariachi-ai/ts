# @mariachi/integration-calendly

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
  - @mariachi/core@0.4.0
  - @mariachi/integrations@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- 92d46eb: New: `@mariachi/integration-calendly`. Calendly's event types and their open times, scheduled events (list, get, cancel), invitees (list, get, and booking through the Scheduling API), no-shows, single-use scheduling links and webhook subscriptions, with a personal access token and `all` generators over Calendly's page tokens. It has `calendlyWebhookAuth` for `WebhookServer` (Calendly's `t=…,v1=…` signature with its three-minute tolerance, retries deduplicated on `calendlyEventKey`), `uuidFromUri`, `inviteeUuids`, `answersByQuestion`, `emailKey`, and a fake for tests. Built from its `contract.json`.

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
