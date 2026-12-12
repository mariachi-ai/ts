# @mariachi/integration-mailchimp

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

- af365d0: New: `@mariachi/integration-mailchimp`, Mailchimp's Marketing API for an app's newsletter audience (not transactional email). `subscribe` with double opt-in by default, the member operations (upsert, get, update, unsubscribe, archive, permanent delete, tags, batch), merge fields and webhooks, all by email through `subscriberHash`, with the data center read from the API key. `mailchimpWebhookAuth` checks `X-Mailchimp-Signature` and answers Mailchimp's GET check of the URL, `MailchimpWebhookBody` reads the form-encoded events, and a fake is included for tests. Built from its `contract.json`.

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
