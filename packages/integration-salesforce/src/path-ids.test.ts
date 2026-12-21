import { createContext } from '@mariachi/core';
import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createSalesforce } from './client';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
const ctx = createContext({ logger });

let provider: LocalProvider;
let salesforce: ReturnType<typeof make>;
const make = () => createSalesforce({ instanceUrl: 'https://acme.my.salesforce.com', clientId: 'c', clientSecret: 's' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  salesforce = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => salesforce.contacts.get(ctx, { id }), 'refused'],
  [(id) => salesforce.contacts.update(ctx, { id, fields: { LastName: 'L' } }), 'refused'],
  [(id) => salesforce.contacts.delete(ctx, { id }), 'refused'],
  [(id) => salesforce.contacts.upsert(ctx, { externalIdField: id, externalId: '1', fields: { LastName: 'L' } }), 'refused'],
  [(id) => salesforce.contacts.upsert(ctx, { externalIdField: 'Plan__c', externalId: id, fields: { LastName: 'L' } })],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
