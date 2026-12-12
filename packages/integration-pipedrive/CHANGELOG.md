# @mariachi/integration-pipedrive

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

- 93c648b: New: `@mariachi/integration-pipedrive`. Persons, organizations, deals, pipelines, stages, fields and notes (API v2, and v1 for notes and webhooks, which have no v2 endpoint), with cursor and offset paging; the three helpers every CRM integration shares (`upsertContactByEmail`, `createDeal` with a stage by id or name, `addNote`); `fieldsBody` for custom fields and `noteHtml` for plain-text notes; `pipedriveWebhookAuth`, checking the HTTP Basic credentials Pipedrive sends with its v2 webhooks, for `WebhookServer`; and a fake for tests. Built from its `contract.json`.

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
