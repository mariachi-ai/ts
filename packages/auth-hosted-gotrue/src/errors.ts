import { MariachiError } from '@mariachi/core';

/**
 * An error of this package that isn't about a caller's credentials (those are `AuthError`s with
 * `auth/*` codes). Its code starts with `hosted-auth/`, and `statusCode` gives the HTTP status:
 *
 * | Code | Status | When |
 * | --- | --- | --- |
 * | `hosted-auth/route-not-found` | 404 | A path the proxy never forwards: the events receiver and the admin API |
 * | `hosted-auth/invalid-path` | 400 | A proxied path the service could read as another one (`..`, `#`, `;`, `//`, an encoded slash, double encoding) |
 * | `hosted-auth/body-too-large` | 413 | A proxied request body over the limit |
 * | `hosted-auth/upstream-unavailable` | 502 | The auth service couldn't be reached, or took too long |
 * | `hosted-auth/user-not-found` | 404 | The admin API has no such user |
 * | `hosted-auth/user-exists` | 409 | The admin API already has a user with that email or phone |
 * | `hosted-auth/invalid-input` | 400 | The admin API refused what was sent (its `error_code` is in `metadata.serviceCode`) |
 * | `hosted-auth/rate-limited` | 503 | The admin API is rate limiting this app |
 * | `hosted-auth/server-key-refused` | 500 | The admin API refused the server key: a configuration fault |
 * | `hosted-auth/host-not-allowed` | 500 | The admin API doesn't allow the host the link would be for: a configuration fault |
 * | `hosted-auth/upstream-failed` | 502 | Any other answer the admin API shouldn't give |
 */
export class HostedAuthError extends MariachiError {
  constructor(
    code: `hosted-auth/${string}`,
    message: string,
    readonly statusCode: number,
    metadata?: Record<string, unknown>,
  ) {
    super(code, message, metadata);
    this.name = 'HostedAuthError';
  }
}
