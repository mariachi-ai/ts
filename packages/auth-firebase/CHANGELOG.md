# @mariachi/auth-firebase

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
  - @mariachi/core@0.4.0
  - @mariachi/auth@0.4.0
  - @mariachi/integrations@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/auth@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0

## 0.2.0

### Minor Changes

- 4ffeaa6: New: `@mariachi/auth-firebase`, Firebase Authentication without the Admin SDK. `createFirebaseAuth` verifies ID tokens against Google's published keys (RS256, project id as audience, `auth_time` checked), optionally asking Firebase whether the user was revoked; `createFirebaseIdentityClient` is an `IdentityClient` on the Identity Toolkit REST API: password and email-link sign-in, refresh and password resets with the web API key, and user management with the service account's own signed OAuth token. Every call goes through `callProvider`. Google and GitHub sign-in stay in the browser's Firebase SDK, and Firebase sends no webhooks. `firebaseWebConfig` gives the browser its public config; `fakeFirebase` stands in for tests. Built from its `contract.json`.

### Patch Changes

- Updated dependencies [4e28be9]
- Updated dependencies [a35a42c]
- Updated dependencies [fb0b344]
- Updated dependencies [c429582]
- Updated dependencies [a162135]
- Updated dependencies [1f0dd86]
- Updated dependencies [df5679e]
  - @mariachi/auth@0.2.0
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0
