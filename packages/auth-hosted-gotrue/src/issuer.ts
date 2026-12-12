import { ConfigError } from '@mariachi/core';

/** The local machine, where plain HTTP is allowed (development and tests). */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '::1' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);
}

/**
 * Checks an issuer URL and returns it without a trailing slash. It must be `https://` (the server
 * key and the signing keys travel to it), or `http://` on this machine; and it carries no query,
 * fragment or credentials, since paths are appended to it.
 */
export function normalizeIssuer(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('hosted-auth/invalid-config', 'Hosted auth: the issuer is not a URL');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new ConfigError('hosted-auth/invalid-config', 'Hosted auth: the issuer must be https:// (http:// only on localhost)');
  }
  // A bare `?` or `#` at the end parses as no query and no fragment, and would swallow every path put after it
  if (/[?#]/.test(value) || url.username || url.password) {
    throw new ConfigError('hosted-auth/invalid-config', 'Hosted auth: the issuer has no query, fragment or credentials');
  }
  return value.replace(/\/+$/, '');
}
