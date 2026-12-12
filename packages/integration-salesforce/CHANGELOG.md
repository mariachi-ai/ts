# @mariachi/integration-salesforce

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

- 51552a8: New: `@mariachi/integration-salesforce`. Signs in by the OAuth client credentials flow (an External Client App's Run As user), keeps the token and renews it on 401; contacts, accounts, opportunities and leads (create, get, update, delete, upsert by external id); SOQL through the `soql` tag, which escapes every value, with paging; all-or-none composite calls; the shared CRM helpers `upsertContactByEmail`, `createDeal` and `addNote`; a shared-secret `salesforceFlowWebhookAuth` for record-triggered flows' HTTP callouts; and a fake for tests. Built from its `contract.json`.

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
