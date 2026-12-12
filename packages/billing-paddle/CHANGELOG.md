# @mariachi/billing-paddle

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
  - @mariachi/core@0.4.0
  - @mariachi/billing@0.4.0
  - @mariachi/integrations@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/billing@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- 27ca12d: New: `@mariachi/billing-paddle`, Paddle Billing behind the billing port, built from its `contract.json`. `createPaddleBillingAdapter` plugs into `DefaultBilling` and `createBillingWebhookHandler` in place of Stripe: customers, plans (lookup keys from `custom_data.lookupKey`), checkout as a transaction opened by Paddle.js, plan changes with Paddle's proration modes, cancel, pause and resume, refunds as adjustments, invoices, credit, usage events and the customer portal; what Paddle can't do (`subscribe`, `charge`, `adjustCreditBalance`, a checkout trial) fails with the port's `billing/not-supported`. It also exports `createPaddle` (the API client), `paddleWebhookAuth` and `verifyPaddleWebhook` for `Paddle-Signature`, and an in-memory fake for tests. It reads Paddle's webhook events through `BillingAdapter.normalizeWebhook`.

### Patch Changes

- Updated dependencies [6b44513]
- Updated dependencies [a35a42c]
- Updated dependencies [eecbaf9]
- Updated dependencies [fb0b344]
- Updated dependencies [c429582]
- Updated dependencies [a162135]
- Updated dependencies [1f0dd86]
- Updated dependencies [df5679e]
- Updated dependencies [1613fb7]
- Updated dependencies [72a1580]
  - @mariachi/billing@0.2.0
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0
  - @mariachi/webhooks@0.2.0
