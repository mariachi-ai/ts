import { type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { OAuthAdapter } from './oauth';

interface Seen { method: string; path: string; body: string }

/** A server on a local port that records each request; `answer` writes the response. */
async function listen(answer: (req: Seen, res: ServerResponse) => void) {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const request = { method: req.method ?? '', path: req.url ?? '', body };
      seen.push(request);
      answer(request, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => { s.closeAllConnections(); s.close(resolve); })));
});

/** A server that redirects every call, to its own `/moved` or to another server's. */
async function redirecting(where: 'same' | 'other', ok: unknown) {
  const reply = (res: ServerResponse) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(ok));
  const other = await listen((_req, res) => reply(res));
  const first = await listen((req, res) => (req.path === '/moved' ? reply(res) : res.writeHead(307, { location: where === 'other' ? `${other.url}/moved` : '/moved' }).end()));
  return {
    url: first.url,
    /** `fetch`, with the host of the first URL swapped for this server. */
    fetch: ((input: string | URL | Request, init?: RequestInit) => fetch(`${first.url}${new URL(input instanceof Request ? input.url : input).pathname}`, init)) as typeof fetch,
    moved: () => [...other.seen, ...first.seen.filter((r) => r.path === '/moved')],
    calls: () => first.seen.length,
  };
}

describe('the token request and redirects', () => {
  it.each(['same', 'other'] as const)('fails a redirect to the %s origin, and sends nothing there', async (where) => {
    const server = await redirecting(where, { access_token: 't', token_type: 'Bearer' });
    const oauth = new OAuthAdapter({ clientId: 'c', clientSecret: 'secret-1', authorizationUrl: `${server.url}/authorize`, tokenUrl: `${server.url}/token`, redirectUri: 'https://app.example.test/callback' } as never);
    await expect(oauth.refreshToken('r')).rejects.toMatchObject({ code: 'auth/oauth-refresh-failed' });
    expect(server.calls()).toBe(1);
    expect(server.moved()).toEqual([]);
  });
});
