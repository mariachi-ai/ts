import { type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from '@mariachi/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createHttpWorkflowEngine } from './http/index';
import { RestateHttpTransport } from './restate/index';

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

const logger: Logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const http = (url: string) => createHttpWorkflowEngine({ url, apiKey: 'k', signingSecret: 's' }, logger);
const restate = (url: string) => new RestateHttpTransport({ ingressUrl: url, adminUrl: url, serviceName: 'Workflows', authToken: 'k' } as never);

const operations: Array<[string, (url: string, id: string) => Promise<unknown>]> = [
  ['http start', (url, id) => http(url).start(id, {})],
  ['http get', (url, id) => http(url).get(id)],
  ['http cancel', (url, id) => http(url).cancel(id)],
  ['http signal, run', (url, id) => http(url).signal(id, 'paid')],
  ['http signal, name', (url, id) => http(url).signal('run', id)],
  ['Restate start', (url, id) => restate(url).invokeRun(id, {} as never)],
  ['Restate signal', (url, id) => restate(url).deliverSignal(id, 'run', 'paid', null)],
  ['Restate cancel, run', (url, id) => restate(url).requestCancel(id, 'run', undefined, null)],
  ['Restate cancel, invocation', (url, id) => restate(url).requestCancel('run', 'run', id, null)],
];

describe('ids in paths', () => {
  it.each(operations)('%s refuses "." and "..", and keeps a slash inside the id', async (_name, call) => {
    const server = await listen((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{}'));
    for (const id of ['.', '..']) await expect(call(server.url, id)).rejects.toMatchObject({ code: 'validation/invalid-input' });
    // Cancelling names the run first: only the second call, with the invocation, has the refused id
    expect(server.seen.filter((r) => r.path.split('/').length < 3)).toEqual([]);
    await call(server.url, 'a/b').catch(() => undefined);
    expect(server.seen.at(-1)!.path.split(/[/?]/)).toContain('a%2Fb');
  });

  it.each(operations.filter(([name]) => name !== 'Restate cancel, invocation'))('%s refuses an empty id', async (_name, call) => {
    const server = await listen((_req, res) => res.writeHead(200).end('{}'));
    await expect(call(server.url, '')).rejects.toMatchObject({ code: 'validation/invalid-input' });
    expect(server.seen).toEqual([]);
  });
});

describe('redirects', () => {
  it.each(operations)('%s sends nothing to where a redirect points', async (_name, call) => {
    for (const where of ['same', 'other'] as const) {
      const server = await redirecting(where, { runId: 'r', invocationId: 'i' });
      await call(server.url, 'run').catch(() => undefined); // cancelling through Restate never fails
      expect(server.calls()).toBeGreaterThan(0);
      expect(server.moved()).toEqual([]);
    }
  });

  it('fails a start that was redirected', async () => {
    const { url } = await redirecting('other', { runId: 'r', invocationId: 'i' });
    await expect(http(url).start('onboard', {})).rejects.toMatchObject({ code: 'workflows/http-start-failed' });
    await expect(restate(url).invokeRun('run', {} as never)).rejects.toMatchObject({ code: 'workflows/restate-ingress-failed' });
  });
});
