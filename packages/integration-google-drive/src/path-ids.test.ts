import { generateKeyPairSync } from 'node:crypto';
import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGoogleDrive } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

let provider: LocalProvider;
let drive: ReturnType<typeof make>;
const make = () => createGoogleDrive({ serviceAccountJson: JSON.stringify({ type: 'service_account', client_email: 'app@example.iam.gserviceaccount.com', private_key: privateKey, token_uri: 'https://oauth2.googleapis.com/token' }) }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  drive = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => drive.files.get(ctx, { fileId: id })],
  [(id) => drive.files.download(ctx, { fileId: id })],
  [(id) => drive.files.export(ctx, { fileId: id, mimeType: 'application/pdf' })],
  [(id) => drive.files.update(ctx, { fileId: id, name: 'b' })],
  [(id) => drive.files.trash(ctx, { fileId: id })],
  [(id) => drive.files.delete(ctx, { fileId: id })],
  [(id) => drive.permissions.create(ctx, { fileId: id, type: 'anyone', role: 'reader' })],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});

describe('an upload and redirects', () => {
  it('fails a redirected upload, and sends nothing to where it points', async () => {
    const elsewhere = await localProvider();
    for (const [location, content] of [[`${elsewhere.url}/moved`, 'small'], ['/moved', 'small'], [`${elsewhere.url}/moved`, 'x'.repeat(6 * 1024 * 1024)]] as const) {
      const moved = await localProvider((r) => (r.path === '/token' ? { json: { access_token: 't', expires_in: 3600 } } : { status: 307, text: '', headers: { location } }));
      const client = createGoogleDrive({ serviceAccountJson: JSON.stringify({ type: 'service_account', client_email: 'app@example.iam.gserviceaccount.com', private_key: privateKey, token_uri: 'https://oauth2.googleapis.com/token' }) }, { fetch: moved.fetch });
      await expect(client.files.upload(ctx, { name: 'a.txt', mimeType: 'text/plain', content })).rejects.toMatchObject({ status: 307 });
      expect(moved.requests.filter((r) => r.path !== '/token')).toHaveLength(1);
      await moved.close();
    }
    expect(elsewhere.requests).toEqual([]);
    await elsewhere.close();
  });

  it("fails when the resumable session's PUT is redirected, and sends the content nowhere else", async () => {
    const elsewhere = await localProvider();
    let sessionUrl = '';
    const moved = await localProvider((r) => {
      if (r.path === '/token') return { json: { access_token: 't', expires_in: 3600 } };
      if (r.method === 'POST') return { status: 200, text: '', headers: { location: sessionUrl } };
      return { status: 307, text: '', headers: { location: `${elsewhere.url}/moved` } };
    });
    sessionUrl = `${moved.url}/session`;
    const client = createGoogleDrive({ serviceAccountJson: JSON.stringify({ type: 'service_account', client_email: 'app@example.iam.gserviceaccount.com', private_key: privateKey, token_uri: 'https://oauth2.googleapis.com/token' }) }, { fetch: moved.fetch });
    await expect(client.files.upload(ctx, { name: 'big.bin', mimeType: 'application/octet-stream', content: 'x'.repeat(6 * 1024 * 1024) })).rejects.toMatchObject({ status: 307 });
    expect(moved.requests.filter((r) => r.path !== '/token').map((r) => [r.method, r.path])).toEqual([['POST', expect.stringContaining('/upload/drive/v3/files')], ['PUT', '/session']]);
    expect(elsewhere.requests).toEqual([]);
    await moved.close();
    await elsewhere.close();
  });
});

describe('a download and redirects', () => {
  it.each([
    ['files.download', (client: ReturnType<typeof make>) => client.files.download(ctx, { fileId: 'f1' })],
    ['files.export', (client: ReturnType<typeof make>) => client.files.export(ctx, { fileId: 'f1', mimeType: 'application/pdf' })],
  ])('%s follows a redirect to another origin without the credential', async (_name, call) => {
    const elsewhere = await localProvider(() => ({ text: 'content' }));
    const moved = await localProvider(() => ({ status: 302, text: '', headers: { location: `${elsewhere.url}/file` } }));
    const file = await call(createGoogleDrive({}, { fetch: moved.fetch, accessToken: async () => 'the-access-token' }));
    expect(new TextDecoder().decode(file.bytes)).toBe('content');
    expect(moved.requests.map((r) => r.headers.authorization)).toEqual(['Bearer the-access-token']);
    expect(elsewhere.requests.map((r) => [r.method, r.path, r.body])).toEqual([['GET', '/file', '']]);
    expect(elsewhere.requests[0]!.headers).not.toHaveProperty('authorization');
    expect(JSON.stringify(elsewhere.requests)).not.toContain('the-access-token');
    await moved.close();
    await elsewhere.close();
  });
});
