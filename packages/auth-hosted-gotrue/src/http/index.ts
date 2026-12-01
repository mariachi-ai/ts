/**
 * `@mariachi/auth-hosted-gotrue/http`: what goes on the app's API server. Needs `@mariachi/api-facade`.
 */
export { AUTH_PATH, AuthProxy, type AuthProxyOptions, forwardedPath, mountAuthProxy, type ProxiedRequest, type ProxiedResponse, rewriteLocation, rewriteSetCookie } from './proxy';
export { AUTH_EVENTS_PATH, AuthEventsController, type AuthEventsOptions } from './events';
export { authUsersMiddleware } from './middleware';
export { normalizeAddress, TrustedProxies, visitorAddress, visitorHost } from './client-address';
