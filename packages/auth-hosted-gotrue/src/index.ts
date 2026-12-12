/**
 * `@mariachi/auth-hosted-gotrue`: sign-in through a hosted, multi-tenant GoTrue-compatible auth
 * service that gives each app its own issuer, keys and server key. This entry has the settings, the
 * token check, the users service and its procedures, and the admin client; the proxy, the events
 * receiver and the users middleware are in `/http`, the tables in `/schema`, the Postgres store in
 * `/postgres`.
 */
export { HOSTED_AUTH_CONFIG, hostedAuthConfigSchema, type HostedAuthSettings, registerHostedAuthConfig, useHostedAuthConfig } from './config';
export { HostedAuthError } from './errors';
export { isAddressOrRange } from './http/client-address';
export { normalizeIssuer } from './issuer';
export { createHostedAuthVerifier, HostedAuthVerifier, type HostedAuthVerifierOptions } from './verifier';
export {
  type AdminUser,
  type AdminUserUpdate,
  type GeneratedLink,
  type GenerateLinkInput,
  type GenerateLinkType,
  HostedAuthAdmin,
  type HostedAuthAdminOptions,
} from './admin';
export {
  type ApplyOutcome,
  AUTH_USER_EVENT_TYPES,
  type AuthUser,
  type AuthUserChange,
  type AuthUserEvent,
  type AuthUserEventType,
  type AuthUserPayload,
  type AuthUserStore,
  authUserEventSchema,
  authUserPayloadSchema,
  type FirstSight,
  toChange,
} from './users/types';
export { AuthUsers, type AuthUsersOptions, type AuthUserStatus } from './users/service';
export { MemoryAuthUserStore } from './users/memory';
export { AUTH_USER_PROCEDURES, registerAuthUserProcedures } from './users/procedures';
