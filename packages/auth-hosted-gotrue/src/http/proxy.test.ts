import { request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';
import { inspect } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiServer } from '@mariachi/api-facade';
import { FakeIssuer } from '../test/fake-issuer';
import { send, sendRaw } from '../test/http';
import { AuthProxy, type AuthProxyOptions, mountAuthProxy, rewriteLocation, rewriteSetCookie, upstreamUrl } from './proxy';

const silent = { info() {}, warn() {}, error() {}, debug() {}, child: () => silent };
const SERVER_KEY = 'sk_test_0123456789abcdef';
const KEY_HEADER = 'X-App-Server-Key';
const issuer = new FakeIssuer();

/** The names the docs give as an example, for a gateway that overwrites `X-Forwarded-*`. */
const CUSTOM = { serverKeyHeader: 'X-Auth-Proxy-Key', visitorAddressHeader: 'X-Auth-Proxy-Client-IP', visitorHostHeader: 'X-Auth-Proxy-Host' };

async function app(options: Partial<AuthProxyOptions> & { issuerUrl?: string; logger?: typeof silent } = {}) {
  const api = createApiServer({ name: 'proxy-test', logger: options.logger ?? silent, prefix: '/api' });
  mountAuthProxy(api, {
    issuer: options.issuerUrl ?? issuer.issuer,
    serverKey: SERVER_KEY,
    serverKeyHeader: options.serverKeyHeader ?? KEY_HEADER,
    visitorAddressHeader: options.visitorAddressHeader,
    visitorHostHeader: options.visitorHostHeader,
    trustedProxies: options.trustedProxies,
    bodyLimitBytes: options.bodyLimitBytes,
    forwardedCookies: options.forwardedCookies,
    timeoutMs: 5_000,
  });
  const base = await api.listen(0, '127.0.0.1');
  return { api, base };
}

let main: Awaited<ReturnType<typeof app>>;
beforeAll(async () => {
  await issuer.start();
  main = await app();
});
afterAll(async () => {
  await main.api.close();
  await issuer.stop();
});
beforeEach(() => {
  issuer.requests.length = 0;
  issuer.handler = (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  };
});

describe('the same-origin proxy', () => {
  it('forwards /auth/v1/<path> with its query to <issuer>/<path>, answering with the service', async () => {
    const res = await send(main.base, { path: '/auth/v1/settings?x=1&y=2', headers: { host: 'app.example.com' } });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true });
    expect(issuer.requests).toHaveLength(1);
    expect(issuer.requests[0]).toMatchObject({ method: 'GET', url: `/t/${issuer.tenant}/settings?x=1&y=2` });
  });

  it('adds the server key and who the visitor is, and drops what the visitor sent in their place', async () => {
    await send(main.base, {
      path: '/auth/v1/user',
      headers: {
        host: 'app.example.com',
        authorization: 'Bearer visitor-token',
        cookie: 'sb=1; other=2',
        [KEY_HEADER]: 'forged-key',
        'x-forwarded-for': '6.6.6.6',
        'x-forwarded-host': 'evil.example.com',
        'x-real-ip': '6.6.6.6',
        forwarded: 'for=6.6.6.6',
        'x-jwt-aud': 'tn_other',
      },
    });
    const headers = issuer.requests[0].headers;
    expect(headers[KEY_HEADER.toLowerCase()]).toBe(SERVER_KEY);
    expect(headers['x-forwarded-for']).toBe('127.0.0.1');
    expect(headers['x-forwarded-host']).toBe('app.example.com');
    expect(headers['x-real-ip']).toBeUndefined();
    expect(headers.forwarded).toBeUndefined();
    expect(headers['x-jwt-aud']).toBeUndefined();
    // The visitor's own credentials go to the issuer, and only there
    expect(headers.authorization).toBe('Bearer visitor-token');
    expect(headers.cookie).toBe('sb=1; other=2');
    expect(headers.host).toBe(new URL(issuer.issuer).host);
  });

  it('believes X-Forwarded-For and X-Forwarded-Host only from a trusted proxy, hop by hop', async () => {
    const behind = await app({ trustedProxies: ['127.0.0.1', '10.0.0.0/8'] });
    try {
      await send(behind.base, { path: '/auth/v1/user', headers: { host: 'internal:3000', 'x-forwarded-for': '6.6.6.6, 203.0.113.9, 10.1.2.3', 'x-forwarded-host': 'app.example.com' } });
      expect(issuer.requests[0].headers['x-forwarded-for']).toBe('203.0.113.9');
      expect(issuer.requests[0].headers['x-forwarded-host']).toBe('app.example.com');
    } finally {
      await behind.api.close();
    }
  });

  it('streams a request body through unchanged', async () => {
    const body = JSON.stringify({ email: 'ada@example.com', password: 'x'.repeat(200_000) });
    issuer.handler = (_req, res, received) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ length: received.length }));
    };
    const res = await send(main.base, { method: 'POST', path: '/auth/v1/signup', headers: { host: 'app.example.com', 'content-type': 'application/json' }, body });
    expect(JSON.parse(res.body)).toEqual({ length: Buffer.byteLength(body) });
    expect(issuer.requests[0].body.toString()).toBe(body);
    expect(issuer.requests[0].headers['content-type']).toBe('application/json');
  });

  it('forwards a body of any type, or none, as sent', async () => {
    await send(main.base, { method: 'POST', path: '/auth/v1/logout', headers: { host: 'app.example.com' }, body: 'raw bytes' });
    await send(main.base, { method: 'POST', path: '/auth/v1/verify', headers: { host: 'app.example.com', 'content-type': 'application/x-www-form-urlencoded' }, body: 'type=signup&token=abc' });
    await send(main.base, { method: 'DELETE', path: '/auth/v1/factors/f1', headers: { host: 'app.example.com' } });
    expect(issuer.requests.map((r) => [r.method, r.body.toString(), r.headers['content-type']])).toEqual([
      ['POST', 'raw bytes', undefined],
      ['POST', 'type=signup&token=abc', 'application/x-www-form-urlencoded'],
      ['DELETE', '', undefined],
    ]);
  });

  it('refuses a body over the limit with 413', async () => {
    const small = await app({ bodyLimitBytes: 1024 });
    try {
      const declared = await send(small.base, { method: 'POST', path: '/auth/v1/token', headers: { host: 'a.example.com', 'content-type': 'application/json' }, body: 'x'.repeat(4096) });
      expect(declared.status).toBe(413);
      expect(JSON.parse(declared.body).error.code).toBe('hosted-auth/body-too-large');
      // Chunked, with no length declared: counted as it streams
      const url = new URL(small.base);
      const chunked = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest({ host: url.hostname, port: url.port, method: 'POST', path: '/auth/v1/token', headers: { host: 'a.example.com', 'content-type': 'application/json' } }, (res) => {
          let text = '';
          res.on('data', (chunk: Buffer) => {
            text += chunk.toString();
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
        });
        req.on('error', reject);
        req.write('x'.repeat(800));
        req.end('x'.repeat(800));
      });
      expect(chunked.status).toBe(413);
      expect(JSON.parse(chunked.body).error.code).toBe('hosted-auth/body-too-large');
    } finally {
      await small.api.close();
    }
  });

  it('streams the response: the first bytes arrive before the service has finished', async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    issuer.handler = async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('first;');
      await finished;
      res.end('second');
    };
    const url = new URL(main.base);
    const text = await new Promise<string>((resolve, reject) => {
      const req = httpRequest({ host: url.hostname, port: url.port, path: '/auth/v1/slow', headers: { host: 'app.example.com' } }, (res) => {
        let seen = '';
        res.on('data', (chunk: Buffer) => {
          seen += chunk.toString();
          if (seen === 'first;') finish();
        });
        res.on('end', () => resolve(seen));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end();
    });
    expect(text).toBe('first;second');
  });

  it("passes redirects back without following them, pointing the issuer's own URLs into /auth/v1", async () => {
    issuer.handler = (req, res) => {
      const to = req.url?.includes('authorize') ? 'https://accounts.example.org/o/oauth2/auth?state=s' : `${issuer.issuer}/verify?token=t`;
      res.writeHead(303, { location: to });
      res.end();
    };
    const external = await send(main.base, { path: '/auth/v1/authorize?provider=google', headers: { host: 'app.example.com' } });
    expect(external.status).toBe(303);
    expect(external.headers.location).toBe('https://accounts.example.org/o/oauth2/auth?state=s');
    const internal = await send(main.base, { path: '/auth/v1/recover', headers: { host: 'app.example.com' } });
    expect(internal.headers.location).toBe('/auth/v1/verify?token=t');
    expect(issuer.requests).toHaveLength(2);
  });

  it("passes every Set-Cookie through as the app's own cookie", async () => {
    issuer.handler = (_req, res) => {
      res.setHeader('set-cookie', [`flow=abc; Path=/t/${issuer.tenant}/callback; Domain=auth.example.net; HttpOnly; Secure; SameSite=Lax`, 'other=1; Path=/']);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    };
    const res = await send(main.base, { path: '/auth/v1/authorize', headers: { host: 'app.example.com' } });
    expect(res.headers['set-cookie']).toEqual(['flow=abc; Path=/auth/v1/callback; HttpOnly; Secure; SameSite=Lax', 'other=1; Path=/']);
  });

  it('never proxies the events receiver or the admin API, however the path is spelled', async () => {
    for (const path of ['/auth/v1/events', '/auth/v1/events/x', '/auth/v1/admin/users', '/auth/v1/%61dmin/users', '/auth/v1/ADMIN/users', '/auth/v1/invite', '/auth/v1/generate_link']) {
      const res = await send(main.base, { path, headers: { host: 'app.example.com' } });
      expect(res.status, path).toBe(404);
    }
    const posted = await send(main.base, { method: 'POST', path: '/auth/v1/events', headers: { host: 'app.example.com', 'content-type': 'application/json' }, body: '{}' });
    expect(posted.status).toBe(404);
    expect(issuer.requests).toHaveLength(0);
  });

  it('refuses a path that would climb out of the issuer', async () => {
    for (const path of ['/auth/v1/../admin/users', '/auth/v1/%2e%2e/x', '/auth/v1/a%2fb', '/auth/v1/a%5cb', '/auth/v1/%E0%A4%A', '/auth/v1/..%2fadmin', '/auth/v1/..\\admin\\users']) {
      const res = await send(main.base, { path, headers: { host: 'app.example.com' } });
      expect([400, 404], path).toContain(res.status);
    }
    expect(issuer.requests).toHaveLength(0);
  });

  describe('a blocked path, written to the socket in other ways', () => {
    const blocked = ['events', 'events/x', 'admin', 'admin/users', 'admin/generate_link', 'invite', 'generate_link'];
    const encodeAll = (text: string) => [...text].map((c) => (c === '/' ? c : `%${c.charCodeAt(0).toString(16)}`)).join('');
    const ways: Array<[string, (path: string) => string]> = [
      ['as it is', (p) => p],
      ['# after it', (p) => `${p}#x`],
      ['# alone', (p) => `${p}#`],
      ['# and a query', (p) => `${p}#?x=1`],
      ['# in the query', (p) => `${p}?x=1#y`],
      ['# in its first segment', (p) => p.replace(/^([^/]+)/, '$1#')],
      ['an encoded #', (p) => `${p}%23x`],
      ['an encoded # in its first segment', (p) => p.replace(/^([^/]+)/, '$1%23')],
      ['a query', (p) => `${p}?x=1`],
      ['an empty query', (p) => `${p}?`],
      ['an encoded ?', (p) => `${p}%3fx`],
      ['a ; parameter', (p) => p.replace(/^([^/]+)/, '$1;x=1')],
      ['a ; at the end', (p) => `${p};`],
      ['an encoded ;', (p) => p.replace(/^([^/]+)/, '$1%3b')],
      ['a slash at the end', (p) => `${p}/`],
      ['two slashes at the end', (p) => `${p}//`],
      ['two slashes before it', (p) => `/${p}`],
      ['three slashes before it', (p) => `//${p}`],
      ['an encoded slash before it', (p) => `%2f${p}`],
      ['two slashes inside it', (p) => p.replace('/', '//')],
      ['a backslash before it', (p) => `\\${p}`],
      ['backslashes for slashes', (p) => p.replaceAll('/', '\\')],
      ['a backslash after it', (p) => `${p}\\`],
      ['an encoded backslash', (p) => `%5c${p}`],
      ['. before it', (p) => `./${p}`],
      ['an encoded . before it', (p) => `%2e/${p}`],
      ['a step in and out', (p) => `token/../${p}`],
      ['an encoded step in and out', (p) => `token/%2e%2E/${p}`],
      ['a half encoded step in and out', (p) => `token/.%2e/${p}`],
      ['an encoded slash in the step', (p) => `token/..%2f${p}`],
      ['a step out and back', (p) => `../v1/${p}`],
      ['. after it', (p) => `${p}/.`],
      ['.. after it', (p) => `${p}/x/..`],
      ['upper case', (p) => p.toUpperCase()],
      ['mixed case', (p) => p[0].toUpperCase() + p.slice(1)],
      ['every letter encoded', encodeAll],
      ['every letter encoded, upper case', (p) => encodeAll(p.toUpperCase())],
      ['double encoding', (p) => encodeAll(p).replaceAll('%', '%25')],
      ['triple encoding', (p) => encodeAll(p).replaceAll('%', '%2525')],
      ['a double encoded slash', (p) => `%252f${p}`],
      ['a double encoded #', (p) => `${p}%2523`],
      ['an encoded tab', (p) => p.replace(/^([^/])/, '$1%09')],
      ['an encoded NUL', (p) => `${p}%00`],
      ['an encoded space', (p) => `${p}%20`],
      ['a letter that folds to ASCII', (p) => p.replace('i', '%C4%B1').replace('s', '%C5%BF')],
    ];

    it.each(ways)('%s: refused, and nothing reaches the service', async (_way, write) => {
      for (const path of blocked) {
        for (const method of ['GET', 'POST']) {
          const target = `/auth/v1/${write(path)}`;
          const status = await sendRaw(main.base, method, target);
          expect([400, 404], `${method} ${target} answered ${status}`).toContain(status);
          expect(issuer.requests.map((r) => r.url), `${method} ${target}`).toEqual([]);
        }
      }
    });
  });

  it('refuses a #, an empty segment and a path that parses to another one, on any path, and forwards the rest exactly as sent', async () => {
    for (const target of ['/auth/v1/token#x', '/auth/v1/token?grant_type=password#x', '/auth/v1//token', '/auth/v1/factors//verify', '/auth/v1/token//', '/auth/v1/token/../user', '/auth/v1/token/%2e%2e/user', '/auth/v1/./user', '/auth/v1/sso\\saml', '/auth/v1/../../t/tn_test/user', '/auth/v1/user;x', '/auth/v1/user%3Bx', '/auth/v1/us%2565r']) {
      expect(await sendRaw(main.base, 'POST', target), target).toBe(400);
    }
    expect(issuer.requests).toHaveLength(0);
    const fine = ['/token?grant_type=password', '/user', '/user/', '/factors/6a1f0c3e-1d2b-4c5d-8e9f-001122334455/verify', '/.well-known/openid-configuration', '/sso/saml/acs', '/callback?code=a%23b&state=x%2Fy', '/user/identities/a%3Ab', '/administrators', '/token/admin'];
    for (const path of fine) expect(await sendRaw(main.base, 'POST', `/auth/v1${path}`), path).toBe(200);
    expect(issuer.requests.map((r) => r.url)).toEqual(fine.map((path) => `/t/${issuer.tenant}${path}`));
  });

  it('fetches the very URL it checked', async () => {
    const fetched: string[] = [];
    const proxy = new AuthProxy({
      issuer: 'https://auth.example.com/t/x/',
      serverKey: SERVER_KEY,
      serverKeyHeader: KEY_HEADER,
      fetch: async (url) => {
        fetched.push(String(url));
        return new Response('{}');
      },
    });
    const ask = (url: string) => proxy.handle({ method: 'GET', url, headers: { host: 'app.example.com' }, peer: '203.0.113.9', body: Readable.from([]) });
    await ask('/auth/v1/verify?token=a&type=signup');
    expect(fetched).toEqual([upstreamUrl('/auth/v1/verify?token=a&type=signup', 'https://auth.example.com/t/x').href]);
    for (const url of ['/auth/v1/invite#x', '/auth/v1/verify#x', '/auth/v1/verify/../invite', 'https://evil.example.com/auth/v1/verify', '/auth/v10/verify']) await expect(ask(url), url).rejects.toThrow();
    expect(fetched).toHaveLength(1);
  });

  it('forwards only the cookies it is told to, when told', async () => {
    const cookie = 'app_session=secret; sb-flow=1; sb-token.0=a=b; other=2';
    const cases: Array<[string[] | undefined, string | undefined]> = [
      [undefined, cookie],
      [['sb-*'], 'sb-flow=1; sb-token.0=a=b'],
      [['sb-flow', 'other'], 'sb-flow=1; other=2'],
      [['SB-FLOW'], undefined],
      [[], undefined],
    ];
    for (const [forwardedCookies, expected] of cases) {
      const own = await app({ forwardedCookies });
      try {
        issuer.requests.length = 0;
        await send(own.base, { path: '/auth/v1/user', headers: { host: 'app.example.com', cookie } });
        expect(issuer.requests[0].headers.cookie, String(forwardedCookies)).toBe(expected);
      } finally {
        await own.api.close();
      }
    }
    expect(() => new AuthProxy({ issuer: issuer.issuer, serverKey: SERVER_KEY, serverKeyHeader: KEY_HEADER, forwardedCookies: ['a b'] })).toThrow(/forwardedCookies/);
  });

  it('warns that the visitor is unknown, once a minute at most', async () => {
    const warned: unknown[][] = [];
    const logger = { ...silent, warn: (...args: unknown[]) => void warned.push(args), child: () => logger };
    const behind = await app({ trustedProxies: ['127.0.0.1'], logger });
    try {
      await send(behind.base, { path: '/auth/v1/user', headers: { host: 'app.example.com', 'x-forwarded-for': '203.0.113.9' } });
      expect(warned).toHaveLength(0);
      for (let i = 0; i < 3; i++) await send(behind.base, { path: '/auth/v1/user', headers: { host: 'app.example.com' } });
      expect(warned).toHaveLength(1);
      expect(warned[0][1]).toMatch(/AUTH_TRUSTED_PROXIES/);
    } finally {
      await behind.api.close();
    }
  });

  it('answers 502 when the service is down', async () => {
    const down = await app({ issuerUrl: 'http://127.0.0.1:1/t/tn_test' });
    try {
      const res = await send(down.base, { path: '/auth/v1/settings', headers: { host: 'app.example.com' } });
      expect(res.status).toBe(502);
      expect(JSON.parse(res.body).error.code).toBe('hosted-auth/upstream-unavailable');
      expect(res.body).not.toContain(SERVER_KEY);
    } finally {
      await down.api.close();
    }
  });

  it('wants a server-key header name, and not one it sets or forwards itself', () => {
    const api = createApiServer({ name: 'x', logger: silent });
    const base = { issuer: 'https://auth.example.com/t/x', serverKey: SERVER_KEY };
    expect(() => mountAuthProxy(api, { ...base, serverKeyHeader: '' })).toThrow(/serverKeyHeader/);
    expect(() => mountAuthProxy(api, { ...base, serverKeyHeader: 'X-Forwarded-For' })).toThrow(/serverKeyHeader/);
    expect(() => mountAuthProxy(api, { ...base, serverKeyHeader: 'Authorization' })).toThrow(/serverKeyHeader/);
    expect(() => mountAuthProxy(api, { ...base, issuer: 'http://auth.example.com/t/x', serverKeyHeader: KEY_HEADER })).toThrow(/https/);
  });
});

describe('the headers the proxy sets', () => {
  let custom: Awaited<ReturnType<typeof app>>;
  beforeAll(async () => {
    custom = await app(CUSTOM);
  });
  afterAll(() => custom.api.close());

  /** Everything the service received, as one string, to look for what a visitor forged. */
  const received = () => JSON.stringify(issuer.requests.map((r) => r.headers));

  it('sends the visitor in the headers the app named, and not in X-Forwarded-* as well', async () => {
    await send(custom.base, { path: '/auth/v1/user', headers: { host: 'app.example.com' } });
    const { headers } = issuer.requests[0];
    expect(headers['x-auth-proxy-key']).toBe(SERVER_KEY);
    expect(headers['x-auth-proxy-client-ip']).toBe('127.0.0.1');
    expect(headers['x-auth-proxy-host']).toBe('app.example.com');
    expect(Object.keys(headers).filter((name) => name.startsWith('x-forwarded') || name === 'forwarded')).toEqual([]);
  });

  it('replaces every copy the browser sent, in any case, any number of times, or named in Connection', async () => {
    const forged: Array<Record<string, string | string[]>> = [
      { 'X-Auth-Proxy-Key': 'forged-1', 'X-Auth-Proxy-Client-IP': '6.6.6.6', 'X-Auth-Proxy-Host': 'evil.example.com' },
      { 'x-auth-proxy-key': 'forged-1', 'X-AUTH-PROXY-CLIENT-IP': '6.6.6.6', 'x-Auth-pRoxy-hOst': 'evil.example.com' },
      { 'X-Auth-Proxy-Key': ['forged-1', 'forged-2'], 'X-Auth-Proxy-Client-IP': ['6.6.6.6', '6.6.6.7'], 'X-Auth-Proxy-Host': ['evil.example.com', 'evil.example.org'] },
      { connection: 'close, X-Auth-Proxy-Key, x-auth-proxy-client-ip, X-AUTH-PROXY-HOST', 'X-Auth-Proxy-Key': 'forged-1', 'X-Auth-Proxy-Client-IP': '6.6.6.6', 'X-Auth-Proxy-Host': 'evil.example.com' },
      // Named in Connection without being sent: the proxy's own still go out
      { connection: 'close, X-Auth-Proxy-Key, X-Auth-Proxy-Client-IP, X-Auth-Proxy-Host' },
      // Spelled as some servers read the same header
      { X_Auth_Proxy_Key: 'forged-1', X_Auth_Proxy_Client_IP: '6.6.6.6', X_Auth_Proxy_Host: 'evil.example.com' },
      { 'X-Forwarded-For': '6.6.6.6', 'X-Forwarded-Host': 'evil.example.com', X_Forwarded_For: '6.6.6.6', 'Sb-Forwarded-For': '6.6.6.6', Forwarded: 'for=6.6.6.6;host=evil.example.com' },
    ];
    for (const headers of forged) {
      issuer.requests.length = 0;
      await send(custom.base, { path: '/auth/v1/user', headers: { host: 'app.example.com', ...headers } });
      expect(issuer.requests[0].headers, JSON.stringify(headers)).toMatchObject({ 'x-auth-proxy-key': SERVER_KEY, 'x-auth-proxy-client-ip': '127.0.0.1', 'x-auth-proxy-host': 'app.example.com' });
      expect(received()).not.toMatch(/forged|6\.6\.6|evil/);
    }
  });

  it('drops forged copies of any names the app chose, also when it has no address to put in their place', async () => {
    const own = await app({ serverKeyHeader: 'X-Edge-Key', visitorAddressHeader: 'X-Edge-Visitor', visitorHostHeader: 'X-Edge-App', trustedProxies: ['127.0.0.1'] });
    try {
      for (const headers of [
        { 'X-Edge-Key': 'forged', 'X-Edge-Visitor': '6.6.6.6', 'X-Edge-App': 'evil.example.com' },
        { 'x-EDGE-key': ['forged', 'forged'], 'x-EDGE-visitor': ['6.6.6.6', '6.6.6.7'], 'x-EDGE-app': ['evil.example.com', 'evil.example.org'] },
        { X_Edge_Key: 'forged', X_Edge_Visitor: '6.6.6.6', X_Edge_App: 'evil.example.com' },
        { connection: 'close, x-edge-visitor', 'X-Edge-Key': 'forged', 'X-Edge-Visitor': '6.6.6.6', 'X-Edge-App': 'evil.example.com' },
      ] as Array<Record<string, string | string[]>>) {
        issuer.requests.length = 0;
        await send(own.base, { path: '/auth/v1/user', headers: { host: 'app.example.com', ...headers } });
        expect(issuer.requests[0].headers).toMatchObject({ 'x-edge-key': SERVER_KEY, 'x-edge-app': 'app.example.com' });
        expect(issuer.requests[0].headers['x-edge-visitor']).toBeUndefined();
        expect(received()).not.toMatch(/forged|6\.6\.6|evil/);
      }
    } finally {
      await own.api.close();
    }
  });

  it("drops forged X-Auth-Proxy-* headers when the app doesn't use those names", async () => {
    await send(main.base, { path: '/auth/v1/user', headers: { host: 'app.example.com', 'X-Auth-Proxy-Key': 'forged', 'X-Auth-Proxy-Client-IP': '6.6.6.6', 'X-Auth-Proxy-Host': 'evil.example.com' } });
    expect(received()).not.toMatch(/forged|6\.6\.6|evil/);
    expect(issuer.requests[0].headers).toMatchObject({ 'x-forwarded-for': '127.0.0.1', 'x-forwarded-host': 'app.example.com' });
  });

  it('sends no address when the visitor is unknown, under either name, and never a list', async () => {
    for (const [names, header] of [[{}, 'x-forwarded-for'], [CUSTOM, 'x-auth-proxy-client-ip']] as const) {
      const behind = await app({ ...names, trustedProxies: ['127.0.0.1', '10.0.0.0/8'] });
      try {
        const addressFor = async (forwardedFor?: string | string[]) => {
          issuer.requests.length = 0;
          await send(behind.base, { path: '/auth/v1/user', headers: { host: 'app.example.com', 'X-Auth-Proxy-Client-IP': '6.6.6.6', ...(forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor }) } });
          expect(issuer.requests).toHaveLength(1);
          expect(received()).not.toContain('6.6.6.6');
          return issuer.requests[0].headers[header];
        };
        expect(await addressFor()).toBeUndefined();
        expect(await addressFor('6.6.6.6, unknown')).toBeUndefined();
        expect(await addressFor('10.0.0.9')).toBeUndefined();
        expect(await addressFor('6.6.6.6, 203.0.113.9, 10.0.0.9')).toBe('203.0.113.9');
        expect(await addressFor(['6.6.6.6', '203.0.113.9'])).toBe('203.0.113.9');
      } finally {
        await behind.api.close();
      }
    }
  });

  it('refuses names that are no header, reserved, clashing, or only half set', () => {
    const make = (names: Partial<AuthProxyOptions>) => () => new AuthProxy({ issuer: 'https://auth.example.com/t/x', serverKey: SERVER_KEY, ...CUSTOM, ...names });
    expect(make({})).not.toThrow();
    const reserved = ['', 'X Space', 'X_Under', 'X-Colon:', '-', 'Authorization', 'cookie', 'Host', 'Connection', 'Transfer-Encoding', 'Forwarded', 'X-Forwarded-Proto', 'X-Real-IP', 'CF-Connecting-IP', 'X-JWT-AUD', 'Content-Type', 'User-Agent', 'Accept', 'Origin', 'Sec-Fetch-Site'];
    for (const setting of ['serverKeyHeader', 'visitorAddressHeader', 'visitorHostHeader'] as const) {
      for (const name of reserved) expect(make({ [setting]: name }), `${setting}=${name}`).toThrow(new RegExp(setting));
    }
    // Each default belongs to its own setting
    expect(make({ visitorAddressHeader: 'X-Forwarded-Host' })).toThrow(/visitorAddressHeader/);
    expect(make({ visitorHostHeader: 'X-Forwarded-For' })).toThrow(/visitorHostHeader/);
    // All different, whatever the case
    expect(make({ visitorAddressHeader: 'x-auth-proxy-key' })).toThrow(/same header/);
    expect(make({ visitorHostHeader: 'x-auth-proxy-key' })).toThrow(/same header/);
    expect(make({ visitorHostHeader: 'x-auth-proxy-client-ip' })).toThrow(/same header/);
    // Both or neither
    expect(make({ visitorAddressHeader: undefined })).toThrow(/or neither/);
    expect(make({ visitorHostHeader: 'x-forwarded-host' })).toThrow(/or neither/);
    expect(make({ visitorAddressHeader: 'x-forwarded-for', visitorHostHeader: 'x-forwarded-host' })).not.toThrow();
  });
});

describe('the server key', () => {
  it('never follows a redirect to another origin, so nothing is sent there', async () => {
    const elsewhere = await new FakeIssuer().start();
    const custom = await app(CUSTOM);
    try {
      const to = `${elsewhere.issuer.replace('127.0.0.1', 'localhost')}/collect`;
      for (const status of [301, 302, 303, 307, 308]) {
        issuer.handler = (_req, res) => {
          res.writeHead(status, { location: to });
          res.end();
        };
        for (const request of [{ method: 'GET' }, { method: 'POST', body: '{}' }]) {
          const res = await send(custom.base, { ...request, path: '/auth/v1/authorize', headers: { host: 'app.example.com', 'content-type': 'application/json' } });
          expect(res.status).toBe(status);
          expect(res.headers.location).toBe(to);
        }
      }
      expect(issuer.requests).toHaveLength(10);
      expect(elsewhere.requests).toHaveLength(0);
    } finally {
      await custom.api.close();
      await elsewhere.stop();
    }
  });

  it('asks fetch not to follow redirects', async () => {
    let init: RequestInit | undefined;
    const proxy = new AuthProxy({
      issuer: 'https://auth.example.com/t/x',
      serverKey: SERVER_KEY,
      ...CUSTOM,
      fetch: async (_url, options) => {
        init = options;
        return new Response('{}');
      },
    });
    await proxy.handle({ method: 'GET', url: '/auth/v1/user', headers: { host: 'app.example.com' }, peer: '203.0.113.9', body: Readable.from([]) });
    expect(init?.redirect).toBe('manual');
  });

  it('goes over https only, except on this machine', () => {
    const make = (url: string) => () => new AuthProxy({ issuer: url, serverKey: SERVER_KEY, ...CUSTOM });
    for (const url of ['http://auth.example.com/t/x', 'http://10.0.0.4/t/x', 'http://auth.internal/t/x', 'http://localhost.example.com/t/x']) expect(make(url), url).toThrow(/https/);
    expect(make('http://localhost:9999/t/x')).not.toThrow();
  });

  it('never reaches the browser, an error, a log or the printed proxy', async () => {
    const logged: unknown[][] = [];
    const push = (...args: unknown[]) => void logged.push(args);
    const logger = { info: push, warn: push, error: push, debug: push, child: () => logger };
    const up = await app({ ...CUSTOM, logger });
    const down = await app({ ...CUSTOM, logger, issuerUrl: 'http://127.0.0.1:1/t/tn_test' });
    try {
      // A service that echoes the request's headers back
      issuer.handler = (req, res) => {
        for (const name of ['x-auth-proxy-key', 'x-auth-proxy-client-ip', 'x-auth-proxy-host']) res.setHeader(name, String(req.headers[name]));
        res.writeHead(500, { 'x-kept': 'yes' });
        res.end('{}');
      };
      const answers = [
        await send(up.base, { path: '/auth/v1/user', headers: { host: 'app.example.com' } }),
        await send(up.base, { path: '/auth/v1/admin/users', headers: { host: 'app.example.com' } }),
        await send(up.base, { path: '/auth/v1/user', headers: { host: 'bad host' } }),
        await send(down.base, { path: '/auth/v1/user', headers: { host: 'app.example.com' } }),
      ];
      expect(answers.map((a) => a.status)).toEqual([500, 404, 400, 502]);
      expect(answers[0].headers['x-kept']).toBe('yes');
      expect(JSON.stringify(answers)).not.toContain(SERVER_KEY);
      expect(logged.length).toBeGreaterThan(0);
      expect(inspect(logged, { depth: 12 })).not.toContain(SERVER_KEY);
    } finally {
      await up.api.close();
      await down.api.close();
    }
    const proxy = new AuthProxy({ issuer: issuer.issuer, serverKey: SERVER_KEY, ...CUSTOM });
    expect(inspect(proxy) + JSON.stringify({ proxy })).not.toContain(SERVER_KEY);
    // A key that can't go in a header is refused at once, unquoted: fetch would quote it in its error
    for (const bad of [`${SERVER_KEY}\nx`, `${SERVER_KEY} x`, `${SERVER_KEY}é`]) {
      let message = '';
      try {
        new AuthProxy({ issuer: issuer.issuer, serverKey: bad, ...CUSTOM });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/serverKey/);
      expect(message).not.toContain(SERVER_KEY);
    }
  });
});

describe('proxy helpers', () => {
  it('upstreamUrl keeps the path and query as sent', () => {
    expect(upstreamUrl('/auth/v1/factors/abc/verify?x=%2F', 'https://auth.example.com/t/x').href).toBe('https://auth.example.com/t/x/factors/abc/verify?x=%2F');
    expect(upstreamUrl('/auth/v1/verify', 'https://auth.example.com').href).toBe('https://auth.example.com/verify');
    expect(() => upstreamUrl('/auth/v1/admin', 'https://auth.example.com/t/x')).toThrow(/not served/);
    // An issuer that would swallow the path is refused before it gets here
    for (const issuer of ['https://auth.example.com/t/x?', 'https://auth.example.com/t/x#']) expect(() => new AuthProxy({ issuer, serverKey: SERVER_KEY, serverKeyHeader: KEY_HEADER }), issuer).toThrow(/no query/);
  });

  it('rewriteLocation and rewriteSetCookie leave what is not the issuer alone', () => {
    const iss = 'https://auth.example.com/t/tn_1';
    expect(rewriteLocation('https://auth.example.com/t/tn_1?x=1', iss)).toBe('/auth/v1?x=1');
    expect(rewriteLocation('/t/tn_1/verify', iss)).toBe('/auth/v1/verify');
    expect(rewriteLocation('https://auth.example.com/t/tn_10/verify', iss)).toBe('https://auth.example.com/t/tn_10/verify');
    expect(rewriteLocation('https://app.example.com/welcome#access_token=x', iss)).toBe('https://app.example.com/welcome#access_token=x');
    expect(rewriteSetCookie('a=b; Path=/elsewhere; domain=.example.com', iss)).toBe('a=b; Path=/elsewhere');
  });
});
