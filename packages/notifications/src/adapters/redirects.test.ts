import { type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { PostmarkEmailAdapter } from './email/postmark';
import { SendGridEmailAdapter } from './email/sendgrid';
import { FcmPushAdapter } from './push/fcm';
import { TwilioSmsAdapter } from './sms/twilio';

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

const email = { to: 'ada@example.test', from: 'app@example.test', subject: 'Hi', text: 'Hi' };
const adapters: Array<[string, (fetch: typeof globalThis.fetch) => Promise<unknown>]> = [
  ['Postmark', (fetch) => new PostmarkEmailAdapter({ apiKey: 'k', fetch }).send(email)],
  ['SendGrid', (fetch) => new SendGridEmailAdapter({ apiKey: 'k', fetch }).send(email)],
  ['Firebase Cloud Messaging', (fetch) => new FcmPushAdapter({ projectId: 'p', accessToken: 't', fetch }).send('device', 'Hi', 'Hi')],
  ['Twilio', (fetch) => new TwilioSmsAdapter({ accountSid: 'AC1', authToken: 't', from: '+15550000001', fetch }).send('+15550000002', 'Hi')],
];

describe('sending and redirects', () => {
  it.each(adapters)('%s fails a redirect, and sends nothing to where it points', async (_name, send) => {
    for (const where of ['same', 'other'] as const) {
      const server = await redirecting(where, { MessageID: 'm', name: 'm', sid: 'm' });
      await expect(send(server.fetch)).rejects.toMatchObject({ code: expect.stringMatching(/^notifications\//) });
      expect(server.calls()).toBe(1);
      expect(server.moved()).toEqual([]);
    }
  });
});

describe('the account settings in paths', () => {
  it.each(['', '.', '..'])('refuses %j', async (id) => {
    const refused = { code: 'validation/invalid-input' };
    await expect(new FcmPushAdapter({ projectId: id, accessToken: 't' }).send('device', 'Hi', 'Hi')).rejects.toMatchObject(refused);
    await expect(new TwilioSmsAdapter({ accountSid: id, authToken: 't', from: '+15550000001' }).send('+15550000002', 'Hi')).rejects.toMatchObject(refused);
  });
});
