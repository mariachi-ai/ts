# @mariachi/integration-google-analytics

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
  - @mariachi/core@0.4.0
  - @mariachi/api-facade@0.4.0
  - @mariachi/integrations@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/api-facade@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0

## 0.2.0

### Minor Changes

- 25c4cb9: New: `@mariachi/integration-google-analytics`, for Google Analytics 4. `gtagSnippet` puts the Google tag in a page's `<head>` with every Consent Mode v2 type denied until the visitor grants it (a setup script the app serves, since pages run no inline script), and `gtagCsp` widens the page's policy for it. `events.send` and `events.validate` speak the Measurement Protocol with the API secret kept out of spans and errors, `gaCookies` reads the tag's client and session IDs, and `signUp`, `login`, `purchase` and `generateLead` build Google's recommended events. `reports.run` and `reports.runRealtime` read the Data API as a service account, and `reportRows` turns a report into plain objects. A fake for tests. Built from its `contract.json`.

### Patch Changes

- Updated dependencies [a35a42c]
- Updated dependencies [fb0b344]
- Updated dependencies [c429582]
- Updated dependencies [a3d1ba6]
- Updated dependencies [a162135]
- Updated dependencies [1f0dd86]
- Updated dependencies [df5679e]
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0
  - @mariachi/api-facade@0.2.0
