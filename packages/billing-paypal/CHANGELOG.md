# @mariachi/billing-paypal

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

- a35a42c: New: `@mariachi/billing-paypal`, PayPal behind the billing port. `createPayPalBillingAdapter` lets `DefaultBilling` take one-time payments as orders the buyer approves and the server captures, subscriptions on billing plans with an approval link, refunds, plans and pause/resume/cancel; what PayPal can't do fails with `billing/not-supported`. `createPayPal` has PayPal's own operations (`ctx` first, OAuth token cached, `PayPal-Request-Id` on every create, capture and refund), deliveries are checked locally against PayPal's certificate and go through `createBillingWebhookHandler` (`payPalSignature(headers)`; the adapter's `normalizeWebhook` reads each event's state again from PayPal's API) or `WebhookServer` (`payPalWebhookAuth`), and `testing` has a fake and a delivery signer. Built from its `contract.json`. Contracts gain the `rsa-sha256-certificate` webhook scheme.

  Subscription payments (`PAYMENT.SALE.COMPLETED`, `.REFUNDED`, `.REVERSED`) re-read the sale and its subscription from PayPal and report `subscription.synced` with `payment.succeeded` or `charge.refunded`, so renewals move `currentPeriodEnd` and a past-due subscription recovers. Through the billing handler a delivery's event id is its signed `PAYPAL-TRANSMISSION-ID`, not the unsigned body `id`, and transmissions more than four days off are refused by default (`webhookToleranceSeconds`).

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
