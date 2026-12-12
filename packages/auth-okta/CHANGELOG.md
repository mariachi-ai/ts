# @mariachi/auth-okta

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
  - @mariachi/core@0.4.0
  - @mariachi/auth@0.4.0
  - @mariachi/auth-oidc@0.4.0
  - @mariachi/integrations@0.4.0
  - @mariachi/server@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/auth@0.3.0
- @mariachi/auth-oidc@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/server@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- 6621a9a: New: `@mariachi/auth-okta`, Okta as the auth port's provider, built from its `contract.json`. `createOktaAuth` verifies access tokens from a custom authorization server (the user is the token's `uid`, its client must be the app's); `createOktaIdentityClient` signs users in through Okta's hosted page with PKCE, refreshes, revokes, gives the logout URL, and reads, finds, creates and deletes users through the Management API, as a private_key_jwt service app or with an API token; `oktaWebhookAuth` receives Event Hooks through `WebhookServer` and answers Okta's one-time verification in its `handshake`, and `oktaAuthEvents` turns deliveries into the port's events.

### Patch Changes

- Updated dependencies [bf87e7c]
- Updated dependencies [4e28be9]
- Updated dependencies [a35a42c]
- Updated dependencies [fb0b344]
- Updated dependencies [c429582]
- Updated dependencies [a162135]
- Updated dependencies [1f0dd86]
- Updated dependencies [df5679e]
- Updated dependencies [72a1580]
  - @mariachi/auth-oidc@0.2.0
  - @mariachi/auth@0.2.0
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0
  - @mariachi/webhooks@0.2.0
  - @mariachi/server@0.2.0
