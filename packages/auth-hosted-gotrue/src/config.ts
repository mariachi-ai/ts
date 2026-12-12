import { registerConfigSection, secret, useConfigSection } from '@mariachi/config';
import { z } from 'zod';
import { DEFAULT_VISITOR_ADDRESS_HEADER, DEFAULT_VISITOR_HOST_HEADER, headerNameProblems, SERVER_KEY_PATTERN } from './headers';
import { isCookiePattern } from './http/cookies';
import { isAddressOrRange } from './http/client-address';
import { normalizeIssuer } from './issuer';

/** The name of the config section `registerHostedAuthConfig` adds (`useConfigSection(HOSTED_AUTH_CONFIG)`). */
export const HOSTED_AUTH_CONFIG = 'hostedAuth';

const issuer = z
  .string()
  .url()
  .transform((value, context) => {
    try {
      return normalizeIssuer(value);
    } catch (error) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: (error as Error).message });
      return z.NEVER;
    }
  });

/** The settings, validated. Every one but the two visitor headers, `trustedProxies` and `forwardedCookies` is required. */
export const hostedAuthConfigSchema = z.object({
  /** The app's issuer, exactly as its tokens carry it in `iss`: `https://<service>/t/<tenant>` (`AUTH_ISSUER`). */
  issuer,
  /** The `aud` the app's tokens carry: its tenant id at the service (`AUTH_AUDIENCE`). */
  audience: z.string().min(1),
  /** The app's server key: sent to the service on every proxied request and to its admin API (`AUTH_SERVER_KEY`). A secret. */
  serverKey: secret(z.string().min(16, 'the server key is at least 16 characters').regex(SERVER_KEY_PATTERN, 'the server key is printable ASCII with no spaces')),
  /** The header the service reads the server key from on proxied requests (`AUTH_SERVER_KEY_HEADER`). */
  serverKeyHeader: z.string(),
  /**
   * The header the service reads the visitor's address from (`AUTH_VISITOR_ADDRESS_HEADER`). Name
   * one, with `visitorHostHeader`, when a gateway between the app and the service overwrites
   * `X-Forwarded-*`; those are then not sent.
   */
  visitorAddressHeader: z.string().default(DEFAULT_VISITOR_ADDRESS_HEADER),
  /** The header the service reads the host the visitor asked for from (`AUTH_VISITOR_HOST_HEADER`). */
  visitorHostHeader: z.string().default(DEFAULT_VISITOR_HOST_HEADER),
  /** The secret the service signs user events with, `whsec_<base64>`; two joined by `|` during a rotation (`AUTH_EVENTS_SECRET`). A secret. */
  eventsSecret: secret(z.string().regex(/^(v1,)?whsec_[A-Za-z0-9+/]+={0,2}(\|(v1,)?whsec_[A-Za-z0-9+/]+={0,2})*$/, 'whsec_<base64>, or several joined by |')),
  /**
   * The app's own reverse proxies and load balancers, as addresses or CIDR ranges
   * (`AUTH_TRUSTED_PROXIES`, comma-separated). Only these may say, in `X-Forwarded-For`, who the
   * visitor is. Empty (the default): the visitor is the address the connection comes from.
   */
  trustedProxies: z.array(z.string().refine(isAddressOrRange, 'an IP address or a CIDR range of /1 or longer')).default([]),
  /**
   * The visitor's cookies that go on to the service, by name, or by prefix with a `*` at the end
   * (`AUTH_FORWARDED_COOKIES`, comma-separated). Unset: all of them, the app's own session cookies
   * included.
   */
  forwardedCookies: z.array(z.string().refine(isCookiePattern, 'a cookie name, or a prefix ending in *')).optional(),
}).superRefine((settings, context) => {
  for (const { setting, message } of headerNameProblems(settings)) context.addIssue({ code: z.ZodIssueCode.custom, path: [setting], message });
});

export type HostedAuthSettings = z.infer<typeof hostedAuthConfigSchema>;

const optional = (value: string | undefined) => (value ? value : undefined);
const list = (value: string | undefined) =>
  optional(value)
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

/**
 * Adds the `hostedAuth` section to `@mariachi/config`, read from the environment:
 *
 * | Setting | Variable |
 * | --- | --- |
 * | `issuer` | `AUTH_ISSUER` |
 * | `audience` | `AUTH_AUDIENCE` |
 * | `serverKey` | `AUTH_SERVER_KEY` |
 * | `serverKeyHeader` | `AUTH_SERVER_KEY_HEADER` |
 * | `visitorAddressHeader` | `AUTH_VISITOR_ADDRESS_HEADER` (default `X-Forwarded-For`) |
 * | `visitorHostHeader` | `AUTH_VISITOR_HOST_HEADER` (default `X-Forwarded-Host`) |
 * | `eventsSecret` | `AUTH_EVENTS_SECRET` |
 * | `trustedProxies` | `AUTH_TRUSTED_PROXIES` (comma-separated) |
 * | `forwardedCookies` | `AUTH_FORWARDED_COOKIES` (comma-separated) |
 *
 * Call it once in `src/config.ts`, before `loadConfig()`; a missing or malformed setting then stops
 * the app at boot with `config/invalid`. Read the section with `useHostedAuthConfig()`.
 */
export function registerHostedAuthConfig(): void {
  registerConfigSection(HOSTED_AUTH_CONFIG, {
    schema: hostedAuthConfigSchema,
    fromEnv: (read) => ({
      issuer: optional(read('AUTH_ISSUER')),
      audience: optional(read('AUTH_AUDIENCE')),
      serverKey: optional(read('AUTH_SERVER_KEY')),
      serverKeyHeader: optional(read('AUTH_SERVER_KEY_HEADER')),
      visitorAddressHeader: optional(read('AUTH_VISITOR_ADDRESS_HEADER')),
      visitorHostHeader: optional(read('AUTH_VISITOR_HOST_HEADER')),
      eventsSecret: optional(read('AUTH_EVENTS_SECRET')),
      trustedProxies: list(read('AUTH_TRUSTED_PROXIES')),
      forwardedCookies: list(read('AUTH_FORWARDED_COOKIES')),
    }),
  });
}

/** The `hostedAuth` section, once `loadConfig()` has read it. */
export function useHostedAuthConfig(): HostedAuthSettings {
  return useConfigSection<HostedAuthSettings>(HOSTED_AUTH_CONFIG);
}
