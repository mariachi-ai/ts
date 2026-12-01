import { request as httpRequest } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiServer } from '@mariachi/api-facade';
import { FakeIssuer } from '../test/fake-issuer';
import { send } from '../test/http';
import { forwardedPath, mountAuthProxy, rewriteLocation, rewriteSetCookie } from './proxy';

const silent = { info() {}, warn() {}, error() {}, debug() {}, child: () => silent };
const SERVER_KEY = 'sk_test_0123456789abcdef';
const KEY_HEADER = 'X-App-Server-Key';
const issuer = new FakeIssuer();

async function app(options: { trustedProxies?: string[]; bodyLimitBytes?: number; issuerUrl?: string } = {}) {
  const api = createApiServer({ name: 'proxy-test', logger: silent, prefix: '/api' });
  mountAuthProxy(api, {
    issuer: options.issuerUrl ?? issuer.issuer,
    serverKey: SERVER_KEY,
    serverKeyHeader: KEY_HEADER,
    trustedProxies: options.trustedProxies,
    bodyLimitBytes: options.bodyLimitBytes,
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
    for (const path of ['/auth/v1/../admin/users', '/auth/v1/%2e%2e/x', '/auth/v1/a%2fb', '/auth/v1/a%5cb', '/auth/v1/%E0%A4%A']) {
      const res = await send(main.base, { path, headers: { host: 'app.example.com' } });
      expect([400, 404], path).toContain(res.status);
    }
    expect(issuer.requests).toHaveLength(0);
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

describe('proxy helpers', () => {
  it('forwardedPath keeps the path as sent', () => {
    expect(forwardedPath('/auth/v1/factors/abc/verify?x=%2F')).toEqual({ path: '/factors/abc/verify', query: '?x=%2F' });
    expect(() => forwardedPath('/auth/v1/admin')).toThrow(/not served/);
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
