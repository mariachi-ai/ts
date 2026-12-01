import { describe, expect, it } from 'vitest';
import { normalizeAddress, TrustedProxies, visitorAddress, visitorHost } from './client-address';

describe('client address', () => {
  const none = new TrustedProxies();
  const lb = new TrustedProxies(['10.0.0.0/8', '127.0.0.1', 'fd00::/8']);

  it('normalizes what sockets and proxies write', () => {
    expect(normalizeAddress('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(normalizeAddress('203.0.113.9:5555')).toBe('203.0.113.9');
    expect(normalizeAddress('[2001:db8::1]:443')).toBe('2001:db8::1');
    expect(normalizeAddress(' 2001:db8::1 ')).toBe('2001:db8::1');
  });

  it('is the connection itself when no proxy is trusted, whatever the header says', () => {
    expect(visitorAddress('203.0.113.9', '6.6.6.6', none)).toBe('203.0.113.9');
    expect(visitorAddress('10.0.0.5', '6.6.6.6', none)).toBe('10.0.0.5');
  });

  it('walks X-Forwarded-For from the right while each hop is trusted', () => {
    expect(visitorAddress('::ffff:10.0.0.5', '6.6.6.6, 203.0.113.9', lb)).toBe('203.0.113.9');
    expect(visitorAddress('10.0.0.5', ['6.6.6.6', '203.0.113.9, 10.0.0.7'], lb)).toBe('203.0.113.9');
    expect(visitorAddress('fd00::1', '2001:db8::5', lb)).toBe('2001:db8::5');
    // The trusted proxy said nothing: it is the visitor's address as far as anyone knows
    expect(visitorAddress('10.0.0.5', undefined, lb)).toBe('10.0.0.5');
    // A hop that isn't an address stops the walk at the last trusted proxy
    expect(visitorAddress('10.0.0.5', '6.6.6.6, unknown', lb)).toBe('10.0.0.5');
  });

  it('takes the host from a trusted proxy, else Host, and refuses a malformed one', () => {
    expect(visitorHost('10.0.0.5', { host: 'internal:3000', 'x-forwarded-host': 'app.example.com' }, lb)).toBe('app.example.com');
    expect(visitorHost('203.0.113.9', { host: 'App.Example.com', 'x-forwarded-host': 'evil.example.com' }, lb)).toBe('app.example.com');
    expect(visitorHost('203.0.113.9', { host: 'app.example.com:8443' }, none)).toBe('app.example.com:8443');
    expect(visitorHost('203.0.113.9', { host: 'bad host/x' }, none)).toBeUndefined();
    expect(visitorHost('203.0.113.9', {}, none)).toBeUndefined();
  });

  it('refuses a trusted proxy that is not an address or range', () => {
    expect(() => new TrustedProxies(['proxy.internal'])).toThrow(/not an address/);
  });
});
