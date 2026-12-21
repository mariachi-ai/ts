# @mariachi/billing-paddle

## 0.4.0

### Patch Changes

- 768c243: Hardening for requests to other services.
  - Ids: `pathSegment` (`@mariachi/core`) turns an id into one segment of a request's path. It
    percent-encodes it and refuses an empty id, `.` and `..` with a `ValidationError`
    (`validation/invalid-input`) before anything is sent. The clients use it wherever a value goes into a
    path; an ordinary id is sent as before.
  - Redirects: `providerRequest`, and the other calls that carry a credential, don't follow redirects. One
    is a failed call: `<integration>/redirected` from `providerRequest`, which isn't retried. If a base URL
    you set answers with a redirect, set the address it points to. Downloads of Zoom recordings and Google
    Drive files still follow theirs, and the credential isn't sent on to another origin.
    The AI adapters (Anthropic, OpenAI, Google) refuse one too, with `ai/redirected`: Anthropic's and
    Google's keys ride in headers fetch would carry to another origin. A Google Drive upload's resumable
    PUT isn't followed either.
  - `@mariachi/integrations/testing` has `localProvider`, a provider on a local port, and `assertPathId`, a
    check for an operation that puts an id in its path.

- Updated dependencies [3c6e48d]
- Updated dependencies [768c243]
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
