import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createTypeform } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let typeform: ReturnType<typeof make>;
const make = () => createTypeform({ token: 't', webhookSecret: 's' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  typeform = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => typeform.forms.get(ctx, { formId: id })],
  [(id) => typeform.responses.list(ctx, { formId: id })],
  [(id) => typeform.webhooks.put(ctx, { formId: id, tag: 'a', url: 'https://app.example.test/hook' })],
  [(id) => typeform.webhooks.put(ctx, { formId: 'f', tag: id, url: 'https://app.example.test/hook' }), 'refused'],
  [(id) => typeform.webhooks.list(ctx, { formId: id })],
  [(id) => typeform.webhooks.delete(ctx, { formId: id, tag: 'a' })],
  [(id) => typeform.webhooks.delete(ctx, { formId: 'f', tag: id })],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
