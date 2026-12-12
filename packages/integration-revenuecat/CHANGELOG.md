# @mariachi/integration-revenuecat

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

- 353841a: New: `@mariachi/integration-revenuecat`, RevenueCat's REST API v2 from its `contract.json`. You can read customers and their active entitlements (every page), list subscriptions and purchases, grant and revoke promotional entitlements, delete customers, and list entitlements, offerings and products. Pure `isEntitled` / `activeEntitlements` helpers read access at a given time. `revenueCatWebhookAuth` checks RevenueCat's HMAC signature, its Authorization header, or both, and dedupes on `event.id`. `customersToRefresh` names the customers to fetch again after a webhook. Includes a fake for tests.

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
