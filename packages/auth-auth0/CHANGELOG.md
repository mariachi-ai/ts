# @mariachi/auth-auth0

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

- 750e6b4: New: `@mariachi/auth-auth0`, Auth0 behind the auth port, built from its `contract.json`. `createAuth0Auth` verifies the tenant's tokens (issuer `https://<domain>/`, its JWKS, the API identifier or client ID as audience) through `@mariachi/auth-oidc`; `createAuth0IdentityClient` is the `IdentityClient` on Universal Login with PKCE, the password-realm and passwordless email-code grants, refresh-token revocation, Auth0's password-reset email and, with a Machine to Machine application, users on the Management API (its token cached until near expiry), every call through `providerRequest`; `auth0LogoutUrl` ends the browser's Auth0 session; `Auth0WebhookController` and `auth0WebhookAuth` receive event streams by their bearer token, normalized to `user.created`, `user.updated` and `user.deleted`; and `/testing` has an in-memory `IdentityClient`, a token signer and event stream deliveries.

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
