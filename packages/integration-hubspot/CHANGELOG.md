# @mariachi/integration-hubspot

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

- 9ae9abf: New: `@mariachi/integration-hubspot`. HubSpot's contacts (with upsert by email), companies, deals and their pipelines, notes, and associations, over CRM v3 and associations v4 with a static access token. It has the three operations every CRM integration shares (`upsertContactByEmail`, `createDeal`, `addNote`), `hubspotWebhookAuth` for `WebhookServer` (HubSpot's v3 signature over the public URL, with retried batches deduplicated), `hubspotEventKey`, `ASSOCIATION_TYPES`, and a fake for tests. Built from its `contract.json`.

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
