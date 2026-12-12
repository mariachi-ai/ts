import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, resetConfig } from '@mariachi/config';
import { registerHostedAuthConfig, useHostedAuthConfig } from './config';

const env = {
  NODE_ENV: 'test',
  AUTH_ISSUER: 'https://auth.example.com/t/tn_abc/',
  AUTH_AUDIENCE: 'tn_abc',
  AUTH_SERVER_KEY: 'sk_live_0123456789abcdef',
  AUTH_SERVER_KEY_HEADER: 'X-App-Server-Key',
  AUTH_EVENTS_SECRET: `whsec_${Buffer.alloc(32, 7).toString('base64')}`,
  AUTH_TRUSTED_PROXIES: '10.0.0.0/8, 192.168.1.4 ,fd00::/8',
};

afterEach(() => resetConfig());
registerHostedAuthConfig();

describe('hostedAuth settings', () => {
  it('reads every setting from the environment', () => {
    const config = loadConfig({}, { env });
    const settings = useHostedAuthConfig();
    expect(settings).toMatchObject({
      issuer: 'https://auth.example.com/t/tn_abc',
      audience: 'tn_abc',
      serverKey: 'sk_live_0123456789abcdef',
      serverKeyHeader: 'X-App-Server-Key',
      visitorAddressHeader: 'X-Forwarded-For',
      visitorHostHeader: 'X-Forwarded-Host',
      trustedProxies: ['10.0.0.0/8', '192.168.1.4', 'fd00::/8'],
    });
    // Logging the config never shows the server key or the events secret
    const logged = JSON.stringify(config);
    expect(logged).not.toContain('sk_live_0123456789abcdef');
    expect(logged).not.toContain(env.AUTH_EVENTS_SECRET);
  });

  it('takes two events secrets during a rotation', () => {
    const second = `whsec_${Buffer.alloc(32, 9).toString('base64')}`;
    loadConfig({}, { env: { ...env, AUTH_EVENTS_SECRET: `${env.AUTH_EVENTS_SECRET}|${second}` } });
    expect(useHostedAuthConfig().eventsSecret).toBe(`${env.AUTH_EVENTS_SECRET}|${second}`);
  });

  it("reads the app's own names for the visitor headers", () => {
    const names = { AUTH_SERVER_KEY_HEADER: 'X-Auth-Proxy-Key', AUTH_VISITOR_ADDRESS_HEADER: 'X-Auth-Proxy-Client-IP', AUTH_VISITOR_HOST_HEADER: 'X-Auth-Proxy-Host' };
    const config = loadConfig({}, { env: { ...env, ...names } });
    expect(useHostedAuthConfig()).toMatchObject({ serverKeyHeader: 'X-Auth-Proxy-Key', visitorAddressHeader: 'X-Auth-Proxy-Client-IP', visitorHostHeader: 'X-Auth-Proxy-Host' });
    expect(JSON.stringify(config)).not.toContain(env.AUTH_SERVER_KEY);
  });

  it('stops the boot on a bad, clashing or half-set visitor header, without showing the server key', () => {
    const custom = { AUTH_VISITOR_ADDRESS_HEADER: 'X-Auth-Proxy-Client-IP', AUTH_VISITOR_HOST_HEADER: 'X-Auth-Proxy-Host' };
    for (const names of [
      { ...custom, AUTH_VISITOR_ADDRESS_HEADER: 'Cookie' },
      { ...custom, AUTH_VISITOR_HOST_HEADER: 'Host' },
      { ...custom, AUTH_VISITOR_HOST_HEADER: 'x-auth-proxy-client-ip' },
      { ...custom, AUTH_VISITOR_ADDRESS_HEADER: 'x-app-server-key' },
      { AUTH_VISITOR_ADDRESS_HEADER: 'X-Auth-Proxy-Client-IP' },
      { AUTH_VISITOR_HOST_HEADER: 'X-Auth-Proxy-Host' },
    ]) {
      resetConfig();
      const thrown = (() => {
        try {
          loadConfig({}, { env: { ...env, ...names } });
        } catch (error) {
          return error as Error & { code?: string; metadata?: unknown };
        }
      })();
      expect(thrown?.code, JSON.stringify(names)).toBe('config/invalid');
      expect(thrown?.message).toMatch(/hostedAuth\.visitor(Address|Host)Header|visitor(Address|Host)Header/);
      expect(JSON.stringify([thrown?.message, thrown?.metadata])).not.toContain(env.AUTH_SERVER_KEY);
    }
  });

  it('defaults to no trusted proxies', () => {
    loadConfig({}, { env: { ...env, AUTH_TRUSTED_PROXIES: '' } });
    expect(useHostedAuthConfig().trustedProxies).toEqual([]);
  });

  it('reads the cookies to forward, all of them when unset', () => {
    loadConfig({}, { env });
    expect(useHostedAuthConfig().forwardedCookies).toBeUndefined();
    resetConfig();
    loadConfig({}, { env: { ...env, AUTH_FORWARDED_COOKIES: 'sb-*, flow' } });
    expect(useHostedAuthConfig().forwardedCookies).toEqual(['sb-*', 'flow']);
  });

  it('stops the boot on a missing or malformed setting', () => {
    for (const [name, value] of [
      ['AUTH_ISSUER', ''],
      ['AUTH_ISSUER', 'http://auth.example.com/t/x'],
      ['AUTH_AUDIENCE', ''],
      ['AUTH_SERVER_KEY', ''],
      ['AUTH_SERVER_KEY', 'short'],
      ['AUTH_SERVER_KEY', 'sk_live_0123456789\nabcdef'],
      ['AUTH_SERVER_KEY_HEADER', ''],
      ['AUTH_SERVER_KEY_HEADER', 'X-Forwarded-For'],
      ['AUTH_SERVER_KEY_HEADER', 'Authorization'],
      ['AUTH_EVENTS_SECRET', 'plain-secret'],
      ['AUTH_TRUSTED_PROXIES', '10.0.0.0/33'],
      ['AUTH_TRUSTED_PROXIES', 'proxy.internal'],
      ['AUTH_TRUSTED_PROXIES', '10.0.0.0/'],
      ['AUTH_TRUSTED_PROXIES', '0.0.0.0/0'],
      ['AUTH_TRUSTED_PROXIES', '::/0'],
      ['AUTH_FORWARDED_COOKIES', 'a b'],
    ]) {
      resetConfig();
      expect(() => loadConfig({}, { env: { ...env, [name]: value } }), `${name}=${value}`).toThrow(expect.objectContaining({ code: 'config/invalid' }));
    }
  });
});
