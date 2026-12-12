# @mariachi/auth-stytch

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
  - @mariachi/core@0.4.0
  - @mariachi/auth@0.4.0
  - @mariachi/integrations@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/auth@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- 7512d8e: New: `@mariachi/auth-stytch`, Stytch (Consumer) as the identity provider. `StytchAuthProvider` checks session JWTs locally against the project's JWKS (audience, issuer, expiry and the session claim), with an optional check with Stytch for older tokens (`maxTokenAgeSeconds`); `StytchIdentityClient` implements the auth port's `IdentityClient` for passwords, emailed codes, Google and GitHub, refresh, sign-out, password resets and users, every call through `callProvider`; `stytchWebhookAuth` checks its Svix-signed webhooks for `WebhookServer`, and `StytchWebhookHandler` normalizes users created, updated and deleted to `user.created`, `user.updated` and `user.deleted`. Built from its `contract.json`, with fakes in `/testing`.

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
