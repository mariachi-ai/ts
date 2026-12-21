---
"@mariachi/ai": patch
"@mariachi/auth": patch
"@mariachi/auth-auth0": patch
"@mariachi/auth-cognito": patch
"@mariachi/auth-descope": patch
"@mariachi/auth-entra": patch
"@mariachi/auth-firebase": patch
"@mariachi/auth-fusionauth": patch
"@mariachi/auth-gotrue": patch
"@mariachi/auth-hosted-gotrue": patch
"@mariachi/auth-kinde": patch
"@mariachi/auth-okta": patch
"@mariachi/auth-stytch": patch
"@mariachi/auth-workos": patch
"@mariachi/billing": patch
"@mariachi/billing-paddle": patch
"@mariachi/billing-paypal": patch
"@mariachi/core": patch
"@mariachi/integration-cal-com": patch
"@mariachi/integration-calendly": patch
"@mariachi/integration-crisp": patch
"@mariachi/integration-google-analytics": patch
"@mariachi/integration-google-drive": patch
"@mariachi/integration-hubspot": patch
"@mariachi/integration-intercom": patch
"@mariachi/integration-mailchimp": patch
"@mariachi/integration-pipedrive": patch
"@mariachi/integration-revenuecat": patch
"@mariachi/integration-salesforce": patch
"@mariachi/integration-supabase": patch
"@mariachi/integration-typeform": patch
"@mariachi/integration-zendesk": patch
"@mariachi/integration-zoom": patch
"@mariachi/integrations": patch
"@mariachi/jobs": patch
"@mariachi/notifications": patch
"@mariachi/workflows": patch
---

Hardening for requests to other services.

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
