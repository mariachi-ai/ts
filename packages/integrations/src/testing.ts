/**
 * `@mariachi/integrations/testing`: what an integration's own tests use. A scripted `fetch` and a provider on a
 * local port, so no test ever calls a provider, and the checks that a call's spans carry only the attributes the plan
 * allows and that ids stay inside their path.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { IntegrationError } from '@mariachi/core';
import { PROVIDER_SPAN_ATTRIBUTES } from './call-provider';

// `mariachi.integration.event` is the inbound webhook span's (WebhookServer's)
const ALLOWED = new Set<string>([...PROVIDER_SPAN_ATTRIBUTES, 'mariachi.integration.event']);

/** A span as `@mariachi/testing`'s `TestTracer` records it. */
export interface SpanLike {
  name: string;
  attributes: Record<string, string | number | boolean>;
  events?: Array<{ name: string; attributes: Record<string, string | number | boolean> }>;
}

/**
 * Fails when a span or one of its events carries an attribute outside the plan's table, or when a value looks
 * like what must never be recorded: an email address, a URL, or a long id-like token.
 */
export function assertProviderSpans(spans: SpanLike[]): void {
  for (const span of spans) {
    for (const [key, value] of [...Object.entries(span.attributes), ...(span.events ?? []).flatMap((e) => Object.entries(e.attributes))]) {
      if (!ALLOWED.has(key)) throw new IntegrationError('integrations/span-attribute', `span "${span.name}" records "${key}", which isn't one of the attributes a provider call may carry`);
      if (typeof value === 'string' && looksSensitive(key, value)) throw new IntegrationError('integrations/span-attribute', `span "${span.name}" records "${key}" = a value that looks like data, not a name`);
    }
  }
}

function looksSensitive(key: string, value: string): boolean {
  if (key === 'mariachi.integration.connection' || key === 'mariachi.tenant_id') return false;
  return /@/.test(value) || /^https?:\/\//.test(value) || (key !== 'server.address' && /[?&=]/.test(value));
}

export interface ScriptedResponse {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string | undefined;
  /** The body parsed as JSON, when it is JSON. */
  json: unknown;
}

/**
 * A `fetch` that answers from a script, in order, and records each request. A request past the end of the
 * script fails the test: a call the test didn't expect.
 */
export function scriptedFetch(...responses: ScriptedResponse[]): typeof fetch & { requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const queue = [...responses];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    // A Headers instance, a record or pairs: all read the same (Headers lowercases the names)
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = typeof init?.body === 'string' ? init.body : undefined;
    let json: unknown;
    try {
      json = body ? JSON.parse(body) : undefined;
    } catch {
      json = undefined;
    }
    requests.push({ method: init?.method ?? 'GET', url, headers, body, json });
    const next = queue.shift();
    if (!next) throw new IntegrationError('integrations/unexpected-request', `unexpected request: ${init?.method ?? 'GET'} ${url.pathname}`);
    const text = next.json !== undefined ? JSON.stringify(next.json) : (next.text ?? '');
    // A null-body status can't carry one
    return new Response([204, 205, 304].includes(next.status ?? 200) ? null : text, {
      status: next.status ?? 200,
      headers: { ...(next.json !== undefined ? { 'content-type': 'application/json' } : {}), ...next.headers },
    });
  }) as typeof fetch & { requests: RecordedRequest[] };
  fn.requests = requests;
  return fn;
}

export interface LocalRequest {
  method: string;
  /** The path as it came over the wire: not decoded, with its query. */
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface LocalProvider {
  /** Give it to the client under test. It's the real `fetch`, with the host of every URL swapped for this server. */
  fetch: typeof fetch;
  /** The server's own address, for a client that takes one. */
  url: string;
  requests: LocalRequest[];
  close(): Promise<void>;
}

/**
 * A provider on a local port, reached with the real `fetch`: what a scripted one can't show, such as the path a
 * request ends up at and whether a redirect is followed. `answer` gives the response (by default `200 {}`).
 */
export async function localProvider(answer: (request: LocalRequest) => ScriptedResponse = () => ({ json: {} })): Promise<LocalProvider> {
  const requests: LocalRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const request = { method: req.method ?? 'GET', path: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      requests.push(request);
      const { status = 200, json, text, headers } = answer(request);
      res.writeHead(status, { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...headers });
      res.end(json !== undefined ? JSON.stringify(json) : text);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    requests,
    fetch: ((input: string | URL | Request, init?: RequestInit) => {
      const at = new URL(input instanceof Request ? input.url : input);
      return fetch(`${url}${at.pathname}${at.search}`, init);
    }) as typeof fetch,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Fails unless the call refuses an empty id, `.` and `..` with `validation/invalid-input` and sends nothing for
 * them, and sends an id with a slash in it as one segment. `slash` is what that id looks like in the path, or
 * `refused` where the client takes only ids of another shape.
 */
export async function assertPathId(provider: LocalProvider, call: (id: string) => Promise<unknown>, slash = 'a%2Fb'): Promise<void> {
  const refuses = async (id: string) => {
    const before = provider.requests.length;
    const code = await call(id).then(
      () => 'no error',
      (error: { code?: string }) => error.code,
    );
    if (code !== 'validation/invalid-input') throw new IntegrationError('integrations/path-id', `the id "${id}" was not refused (${code}): ${call}`);
    if (provider.requests.length !== before) throw new IntegrationError('integrations/path-id', `the id "${id}" was refused after a request was sent: ${call}`);
  };
  for (const id of ['', '.', '..']) await refuses(id);
  if (slash === 'refused') return refuses('a/b');
  const before = provider.requests.length;
  await call('a/b').catch(() => undefined); // only the path matters here, not whether the answer fits
  const paths = provider.requests.slice(before).map((r) => r.path);
  if (!paths.some((path) => path.split('?')[0]!.split(/[/:]/).includes(slash))) {
    throw new IntegrationError('integrations/path-id', `no request had "${slash}" as one segment of its path: ${paths.join(', ') || 'none was sent'}: ${call}`);
  }
}
