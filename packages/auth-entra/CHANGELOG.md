# @mariachi/auth-entra

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
  - @mariachi/core@0.4.0
  - @mariachi/auth@0.4.0
  - @mariachi/integrations@0.4.0
  - @mariachi/server@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/auth@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/server@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- 498c91b: New: `@mariachi/auth-entra`, the auth port's adapter for Microsoft Entra ID and Entra External ID, built from its `contract.json`. `createEntraAuth` verifies v2.0 access tokens against the tenant's own keys (one tenant, or any with `organizations`, each checked against its `tid`); `createEntraIdentityClient` signs in with PKCE, refreshes, builds the sign-out URL, and gets, finds, creates and deletes users through Microsoft Graph with the app's own token; `entraWebhookAuth` receives Graph change notifications on users (the `clientState` checked in constant time, the validation handshake answered) and `entraAuthEvents` reads them as `user.updated` and `user.deleted`; `createEntraSubscriptions().ensureUsers` keeps the subscription alive. Every call is one `entra <operation>` span.

### Patch Changes

- Updated dependencies [4e28be9]
- Updated dependencies [a35a42c]
- Updated dependencies [fb0b344]
- Updated dependencies [c429582]
- Updated dependencies [a162135]
- Updated dependencies [1f0dd86]
- Updated dependencies [df5679e]
- Updated dependencies [72a1580]
  - @mariachi/auth@0.2.0
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0
  - @mariachi/webhooks@0.2.0
  - @mariachi/server@0.2.0
