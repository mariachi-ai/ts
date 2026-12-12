import { createContext } from '@mariachi/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProviderError } from './provider-error';
import { providerRequest } from './request';
import { type LocalProvider, assertPathId, localProvider } from './testing';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });
class AcmeError extends ProviderError {}

describe('providerRequest and redirects', () => {
  let elsewhere: LocalProvider;
  let provider: LocalProvider;
  let status = 302;
  let location: string | undefined;
  beforeEach(async () => {
    elsewhere = await localProvider(() => ({ json: { id: 'w1' } }));
    provider = await localProvider((r) => (r.path === '/moved' ? { json: { id: 'w1' } } : { status, text: 'moved', ...(location === undefined ? {} : { headers: { location } }) }));
  });
  afterEach(() => Promise.all([provider.close(), elsewhere.close()]));

  const send = (method: 'GET' | 'POST') =>
    providerRequest(
      ctx,
      { integration: 'acme', operation: 'widgets.call', category: 'crm', server: '127.0.0.1' },
      { method, url: `${provider.url}/widgets`, headers: { 'x-api-token': 'key-1' }, ...(method === 'POST' ? { form: { client_secret: 'secret-1' } } : {}) },
      { schema: z.object({ id: z.string() }), error: AcmeError, failure: () => ({ reason: 'mapped' }), deps: { sleep: async () => {} } },
    ).catch((e) => e);

  const cases = [301, 302, 303, 307, 308].flatMap((code) => (['GET', 'POST'] as const).map((method) => [code, method] as const));

  it.each(cases)('fails a %i to a %s at another origin, which gets nothing', async (code, method) => {
    status = code;
    location = `${elsewhere.url}/moved?signature=abc`;
    const error = await send(method);
    expect(error).toBeInstanceOf(AcmeError);
    expect(error).toMatchObject({ code: 'acme/redirected', category: 'unavailable', status: code });
    expect(error.message).not.toContain('signature');
    expect(elsewhere.requests).toEqual([]);
    expect(provider.requests).toHaveLength(1); // and it isn't retried
  });

  it.each(cases)('fails a %i to a %s at the same origin', async (code, method) => {
    status = code;
    location = '/moved';
    expect(await send(method)).toMatchObject({ code: 'acme/redirected', status: code });
    expect(provider.requests.map((r) => r.path)).toEqual(['/widgets']);
  });

  it.each([300, 304])("leaves a %i to the client's own reading, and doesn't follow it", async (code) => {
    status = code;
    location = `${elsewhere.url}/moved`;
    expect(await send('POST')).toMatchObject({ code: 'acme/mapped', status: code });
    expect(elsewhere.requests).toEqual([]);
  });

  it('fails a redirect that says nowhere to go', async () => {
    status = 302;
    location = undefined;
    expect(await send('GET')).toMatchObject({ code: 'acme/redirected' });
  });
});

describe('assertPathId', () => {
  it('fails a call that takes "..", changes the id, or sends before it refuses', async () => {
    const provider = await localProvider();
    const refuse = () => Promise.reject(Object.assign(new Error('no'), { code: 'validation/invalid-input' }));
    const bad = (id: string) => ['', '.', '..'].includes(id);
    try {
      await expect(assertPathId(provider, (id) => provider.fetch(`https://api.example.test/users/${encodeURIComponent(id)}`))).rejects.toThrow('was not refused');
      const sendsFirst = async (id: string) => {
        await provider.fetch('https://api.example.test/users');
        return bad(id) ? refuse() : undefined;
      };
      await expect(assertPathId(provider, sendsFirst)).rejects.toThrow('after a request');
      await expect(assertPathId(provider, (id) => (bad(id) ? refuse() : provider.fetch(`https://api.example.test/users/${id}`)))).rejects.toThrow('as one segment');
      await assertPathId(provider, (id) => (bad(id) ? refuse() : provider.fetch(`https://api.example.test/users/${encodeURIComponent(id)}`)));
    } finally {
      await provider.close();
    }
  });
});
