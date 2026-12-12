import { BlockList, isIP } from 'node:net';
import { ConfigError } from '@mariachi/core';

/** An address as it appears in a socket or a header, made comparable: no brackets, no port, no IPv6 zone, no IPv4-in-IPv6 prefix. */
export function normalizeAddress(value: string): string {
  let address = value.trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(address);
  if (bracketed) address = bracketed[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(address)) address = address.slice(0, address.lastIndexOf(':'));
  // `fe80::1%eth0`: the zone means something on this machine only
  if (isIP(address) === 6) address = address.split('%')[0];
  const mapped = /^::ffff:(\d{1,3}(\.\d{1,3}){3})$/i.exec(address);
  return mapped ? mapped[1] : address;
}

/**
 * The app's own reverse proxies: addresses and CIDR ranges. Only a connection from one of them may
 * say who the visitor is (`X-Forwarded-For`) and which host they asked for (`X-Forwarded-Host`).
 */
export class TrustedProxies {
  private readonly list = new BlockList();
  private readonly count: number;

  constructor(entries: readonly string[] = []) {
    for (const entry of entries) {
      const [address, bits] = entry.trim().split('/');
      const family = isIP(address);
      if (family === 0) throw new ConfigError('hosted-auth/invalid-config', `Hosted auth: trusted proxy "${entry}" is not an address or CIDR range`);
      const type = family === 4 ? 'ipv4' : 'ipv6';
      if (bits === undefined) this.list.addAddress(address, type);
      else this.list.addSubnet(address, Number(bits), type);
    }
    this.count = entries.length;
  }

  has(address: string): boolean {
    if (this.count === 0) return false;
    const normalized = normalizeAddress(address);
    const family = isIP(normalized);
    if (family === 0) return false;
    return this.list.check(normalized, family === 4 ? 'ipv4' : 'ipv6');
  }
}

/** Every value of a header, in order. An empty one is kept: what comes before it is not the last. */
function headerList(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value.join(',') : value).split(',').map((entry) => entry.trim());
}

/**
 * Who the visitor is: the connection's own address, unless that is a trusted proxy, in which case
 * the address that proxy put last in `X-Forwarded-For`, and so on while each hop is trusted. A
 * visitor who isn't behind a trusted proxy can write anything in the header and it is ignored.
 *
 * Undefined when that can't be told: the connection has no address, or the walk ends at a trusted
 * proxy (it sent no header, or a hop that isn't an address). The proxy's own address is never
 * given as the visitor's: every visitor behind it would be counted as one.
 */
export function visitorAddress(peer: string, forwardedFor: string | string[] | undefined, trusted: TrustedProxies): string | undefined {
  let address = normalizeAddress(peer);
  const hops = headerList(forwardedFor);
  while (trusted.has(address)) address = normalizeAddress(hops.pop() ?? '');
  return isIP(address) === 0 ? undefined : address;
}

const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?(?::\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](?::\d{1,5})?$/;

/**
 * The host the visitor asked for: what the nearest trusted proxy says in `X-Forwarded-Host` (its
 * last value), else the request's `Host`. Undefined when it isn't a host name.
 */
export function visitorHost(peer: string, headers: Record<string, string | string[] | undefined>, trusted: TrustedProxies): string | undefined {
  const forwarded = trusted.has(peer) ? headerList(headers['x-forwarded-host']).pop() : undefined;
  const raw = forwarded || headerList(headers.host)[0];
  return raw && HOST.test(raw) ? raw.toLowerCase() : undefined;
}

/**
 * The host of the request a context was made for, for a call the app's server makes while it answers
 * one. Undefined outside a request, and when an `X-Forwarded-Host` is there that can't be put down
 * to a trusted proxy (`ctx.request.ip` is already the visitor's when the server has `trustProxy` on).
 */
export function contextHost(ctx: object, trusted: TrustedProxies): string | undefined {
  const request = (ctx as { request?: { ip?: unknown; headers?: Record<string, string | string[] | undefined> } }).request;
  if (!request?.headers) return undefined;
  const peer = typeof request.ip === 'string' ? request.ip : '';
  if (request.headers['x-forwarded-host'] !== undefined && !trusted.has(peer)) return undefined;
  return visitorHost(peer, request.headers, trusted);
}
