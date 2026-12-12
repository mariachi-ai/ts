# @mariachi/integration-cal-com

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

- 6b71e2b: New: `@mariachi/integration-cal-com`, Cal.com through API v2 with an API key. The key's user, event types, free slots (`slotList` makes them one list in UTC), and bookings: create, get, list with cursor paging, cancel, reschedule, confirm and decline, each endpoint sent the `cal-api-version` it asks for (`CAL_API_VERSIONS`). Webhooks: `webhooks.create/list/delete`, `calComWebhookAuth` for `WebhookServer` (hex HMAC-SHA256 of the raw body, deduplicated on the signature), `CalComWebhookBody`, and `webhookBooking`, which reads the booking from every booking event, the flat meeting events too. `bookingPageUrl`, `calLink` and `attendeeEmails` for booking pages, the embed and matching bookings to an app's users, and a fake for tests. Built from its `contract.json`.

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
