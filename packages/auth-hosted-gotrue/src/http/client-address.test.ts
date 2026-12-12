import { describe, expect, it } from 'vitest';
import { contextHost, isAddressOrRange, normalizeAddress, TrustedProxies, visitorAddress, visitorHost } from './client-address';

describe('client address', () => {
  const none = new TrustedProxies();
  const lb = new TrustedProxies(['10.0.0.0/8', '127.0.0.1', 'fd00::/8']);

  it('normalizes what sockets and proxies write', () => {
    expect(normalizeAddress('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(normalizeAddress('203.0.113.9:5555')).toBe('203.0.113.9');
    expect(normalizeAddress('[2001:db8::1]:443')).toBe('2001:db8::1');
    expect(normalizeAddress(' 2001:db8::1 ')).toBe('2001:db8::1');
    expect(normalizeAddress('fe80::1%eth0')).toBe('fe80::1');
  });

  it('is the connection itself when no proxy is trusted, whatever the header says', () => {
    expect(visitorAddress('203.0.113.9', '6.6.6.6', none)).toBe('203.0.113.9');
    expect(visitorAddress('10.0.0.5', '6.6.6.6', none)).toBe('10.0.0.5');
  });

  it('walks X-Forwarded-For from the right while each hop is trusted', () => {
    expect(visitorAddress('::ffff:10.0.0.5', '6.6.6.6, 203.0.113.9', lb)).toBe('203.0.113.9');
    expect(visitorAddress('10.0.0.5', ['6.6.6.6', '203.0.113.9, 10.0.0.7'], lb)).toBe('203.0.113.9');
    expect(visitorAddress('fd00::1', '2001:db8::5', lb)).toBe('2001:db8::5');
  });

  it("is unknown when the walk ends at a trusted proxy: never the proxy's own address, never the visitor's word", () => {
    expect(visitorAddress('10.0.0.5', undefined, lb)).toBeUndefined();
    expect(visitorAddress('10.0.0.5', '', lb)).toBeUndefined();
    expect(visitorAddress('10.0.0.5', '10.0.0.6, 10.0.0.7', lb)).toBeUndefined();
    // The nearest hop isn't an address, or is empty: what's left of it is the visitor's to write
    for (const last of ['unknown', '', '203.0.113.9 198.51.100.1', '203.0.113', 'app.example.com']) {
      expect(visitorAddress('10.0.0.5', `6.6.6.6, ${last}`, lb), last).toBeUndefined();
    }
    // A connection with no address: a Unix socket, or one already closed
    expect(visitorAddress('', '6.6.6.6', none)).toBeUndefined();
    expect(visitorAddress('', '6.6.6.6', lb)).toBeUndefined();
  });

  it('takes the host from a trusted proxy, else Host, and refuses a malformed one', () => {
    expect(visitorHost('10.0.0.5', { host: 'internal:3000', 'x-forwarded-host': 'app.example.com' }, lb)).toBe('app.example.com');
    expect(visitorHost('203.0.113.9', { host: 'App.Example.com', 'x-forwarded-host': 'evil.example.com' }, lb)).toBe('app.example.com');
    expect(visitorHost('203.0.113.9', { host: 'app.example.com:8443' }, none)).toBe('app.example.com:8443');
    expect(visitorHost('203.0.113.9', { host: 'bad host/x' }, none)).toBeUndefined();
    expect(visitorHost('203.0.113.9', {}, none)).toBeUndefined();
  });

  it('takes the host a context was made for, and none when it cannot be told', () => {
    const ctx = (ip: string, headers: Record<string, string>) => ({ request: { ip, headers } });
    expect(contextHost({}, lb)).toBeUndefined();
    expect(contextHost(ctx('203.0.113.9', { host: 'App.example.com' }), lb)).toBe('app.example.com');
    expect(contextHost(ctx('10.0.0.5', { host: 'internal:3000', 'x-forwarded-host': 'app.example.com' }), lb)).toBe('app.example.com');
    // Forged by a visitor, or from a proxy the server has already seen past: can't be told apart
    expect(contextHost(ctx('203.0.113.9', { host: 'internal:3000', 'x-forwarded-host': 'evil.example.com' }), lb)).toBeUndefined();
  });

  it('refuses a trusted proxy that is not an address or range', () => {
    for (const entry of ['proxy.internal', '', '10.0.0.0/', '10.0.0.0/0', '0.0.0.0/0', '::/0', '10.0.0.0/00', '10.0.0.0/33', '10.0.0.0/8/8', '10.0.0.0/-1', 'fe80::1%eth0']) {
      expect(() => new TrustedProxies([entry]), entry).toThrow(/not an address/);
      expect(isAddressOrRange(entry), entry).toBe(false);
    }
    expect(new TrustedProxies([' 10.0.0.0/8 ', 'fd00::/8', '::1']).has('10.1.2.3')).toBe(true);
  });
});
