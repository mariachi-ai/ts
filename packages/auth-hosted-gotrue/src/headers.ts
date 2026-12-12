import { ConfigError } from '@mariachi/core';

/** Where the visitor's address and the app's host go unless the app names other headers. */
export const DEFAULT_VISITOR_ADDRESS_HEADER = 'X-Forwarded-For';
export const DEFAULT_VISITOR_HOST_HEADER = 'X-Forwarded-Host';

/** Hop-by-hop headers (RFC 9110 7.6.1), never forwarded either way. */
export const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

/**
 * Request headers the proxy drops: the visitor's word about their address or host (the proxy sets
 * its own), the host (the issuer's is used), and what the service would take as an instruction
 * (`X-JWT-AUD` picks a token's audience in GoTrue).
 */
const DROPPED = /^(host|forwarded|x-forwarded-.*|x-real-ip|x-client-ip|true-client-ip|cf-connecting-ip|fastly-client-ip|x-cluster-client-ip|x-original-forwarded-for|sb-forwarded-for|x-jwt-aud|accept-encoding|expect|content-length)$/;

/**
 * The family the docs suggest for the proxy's own headers. Dropped from every visitor, also when
 * the app uses other names: a service that reads these would believe them beside a valid key.
 */
const PROXY_FAMILY = /^x-auth-proxy-/;

/** Headers a visitor's request carries of its own, which the proxy passes on: none can be one of the proxy's. */
const FORWARDED = /^(authorization|cookie|accept|accept-.*|content-.*|user-agent|origin|referer|range|if-.*|cache-control|pragma|date|via|from|sec-.*|access-control-.*|set-cookie)$/;

/**
 * A visitor's header name as the service might read it: lower case, and with every other character
 * a hyphen, because some servers take `X_Forwarded_For` for `X-Forwarded-For`.
 */
export function comparableName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '-');
}

/** Whether the proxy drops this header from a visitor's request, whatever the app's settings. `name` is a `comparableName`. */
export function isDroppedRequestHeader(name: string): boolean {
  return HOP_BY_HOP.has(name) || DROPPED.test(name) || PROXY_FAMILY.test(name);
}

/** The headers the proxy sets on a request to the service. */
export interface ProxyHeaderNames {
  /** The app's server key. */
  serverKeyHeader: string;
  /** The visitor's address. Default `X-Forwarded-For`. */
  visitorAddressHeader?: string;
  /** The host the visitor asked for. Default `X-Forwarded-Host`. */
  visitorHostHeader?: string;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether the app named its own header for the visitor's host. */
export function isCustomHostHeader(name: string | undefined): name is string {
  return name !== undefined && !same(name, DEFAULT_VISITOR_HOST_HEADER);
}

/** What is wrong with one name, or undefined. `ownDefault` is the one reserved name this setting may have. */
export function headerNameProblem(name: string | undefined, ownDefault?: string): string | undefined {
  if (!name || !/^[A-Za-z0-9-]*[A-Za-z0-9][A-Za-z0-9-]*$/.test(name)) return 'is required, a header name: letters, digits and hyphens';
  if (ownDefault && same(name, ownDefault)) return undefined;
  const lower = name.toLowerCase();
  return HOP_BY_HOP.has(lower) || DROPPED.test(lower) || FORWARDED.test(lower) ? 'names a header the proxy sets, drops or forwards itself' : undefined;
}

/** What is wrong with the three names, by setting; empty when they can be used. */
export function headerNameProblems(names: ProxyHeaderNames): Array<{ setting: keyof ProxyHeaderNames; message: string }> {
  const { serverKeyHeader, visitorAddressHeader = DEFAULT_VISITOR_ADDRESS_HEADER, visitorHostHeader = DEFAULT_VISITOR_HOST_HEADER } = names;
  const problems: Array<{ setting: keyof ProxyHeaderNames; message: string }> = [];
  const check = (setting: keyof ProxyHeaderNames, name: string | undefined, ownDefault?: string) => {
    const message = headerNameProblem(name, ownDefault);
    if (message) problems.push({ setting, message });
  };
  check('serverKeyHeader', serverKeyHeader);
  check('visitorAddressHeader', visitorAddressHeader, DEFAULT_VISITOR_ADDRESS_HEADER);
  check('visitorHostHeader', visitorHostHeader, DEFAULT_VISITOR_HOST_HEADER);
  if (problems.length > 0) return problems;

  if (same(visitorAddressHeader, serverKeyHeader)) problems.push({ setting: 'visitorAddressHeader', message: 'is the same header as `serverKeyHeader`' });
  if (same(visitorHostHeader, serverKeyHeader)) problems.push({ setting: 'visitorHostHeader', message: 'is the same header as `serverKeyHeader`' });
  if (same(visitorHostHeader, visitorAddressHeader)) problems.push({ setting: 'visitorHostHeader', message: 'is the same header as `visitorAddressHeader`' });
  // One of each would leave the service reading the visitor from two sets of headers
  const customAddress = !same(visitorAddressHeader, DEFAULT_VISITOR_ADDRESS_HEADER);
  if (customAddress !== isCustomHostHeader(visitorHostHeader)) {
    problems.push({ setting: customAddress ? 'visitorHostHeader' : 'visitorAddressHeader', message: 'must be set too: name both visitor headers, or neither' });
  }
  return problems;
}

/** The three names in lower case, or a `ConfigError` saying which can't be used. */
export function resolveHeaderNames(names: ProxyHeaderNames, owner: string): { serverKey: string; visitorAddress: string; visitorHost: string } {
  const [problem] = headerNameProblems(names);
  if (problem) throw new ConfigError('hosted-auth/invalid-config', `${owner}: \`${problem.setting}\` ${problem.message}`);
  return {
    serverKey: names.serverKeyHeader.toLowerCase(),
    visitorAddress: (names.visitorAddressHeader ?? DEFAULT_VISITOR_ADDRESS_HEADER).toLowerCase(),
    visitorHost: (names.visitorHostHeader ?? DEFAULT_VISITOR_HOST_HEADER).toLowerCase(),
  };
}

/** Printable ASCII, no spaces. Anything else can't go in a header, and `fetch` would quote the key in its error. */
export const SERVER_KEY_PATTERN = /^[\x21-\x7e]+$/;

/** Checks the key can be sent, without ever quoting it. */
export function assertServerKey(serverKey: string, owner: string): void {
  if (!serverKey) throw new ConfigError('hosted-auth/invalid-config', `${owner}: \`serverKey\` is required`);
  if (!SERVER_KEY_PATTERN.test(serverKey)) throw new ConfigError('hosted-auth/invalid-config', `${owner}: \`serverKey\` has a character that can't be sent in a header`);
}
