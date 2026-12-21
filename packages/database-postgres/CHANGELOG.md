# @mariachi/database-postgres

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
- Updated dependencies [768c243]
  - @mariachi/core@0.4.0
  - @mariachi/database@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/core@0.3.0
- @mariachi/database@0.3.0

## 0.2.0

### Minor Changes

- 0f99b77: `prepare: false` in the database config turns named prepared statements off, for a pooler in transaction mode that doesn't keep them (Supabase's shared pooler on port 6543, PgBouncer before 1.21). On by default, as before.

### Patch Changes

- Updated dependencies [fb0b344]
- Updated dependencies [0f99b77]
- Updated dependencies [c429582]
- Updated dependencies [a162135]
  - @mariachi/core@0.2.0
  - @mariachi/database@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [f04e223]
- Updated dependencies [0964659]
- Updated dependencies [8486aa5]
- Updated dependencies [867c6ca]
  - @mariachi/core@0.1.1
  - @mariachi/database@0.1.1

## 0.1.0

### Minor Changes

- 662ccc5: Harden the framework core: architecture, security, data, async, HTTP, CLI and docs.

  Breaking changes to migrate:
  - **Communication**
    - The call signature is now `communication.call(ctx, name, input)`, with `ctx` first.
    - Procedures register as `register(name, { schema: { input, output }, handler })`.
    - Duplicate names throw `communication/duplicate-procedure`.
    - Declare procedure types with `declare module '@mariachi/communication' { interface Procedures { ... } }`.
  - **Dependency injection**
    - Abstract services take an explicit `deps` or instrumentation object instead of reading the global container in their constructors.
    - Container keys are typed (`createKey<T>()`, `KEYS`).
  - **Config**
    - Importing `@mariachi/config` no longer loads `.env`. Pass `loadConfig({ dotenv: true })` or load it yourself.
    - Invalid config throws `ConfigError`.
  - **HTTP**
    - The api-facade stub auth strategies, the auth resolver and `createRouter` are removed. Use `bearerStrategy`, `apiKeyStrategy`, `serviceTokenStrategy` or `hmacSignatureStrategy`, or use `SignatureAuthController` for webhooks.
    - Controller routes declare Zod schemas and are prefixed automatically.
    - Health and OpenAPI routes live under the server prefix, for example `/api/health/ready`.
    - Errors use the JSON error envelope.
  - **Database**
    - A repository with a `tenantColumn` throws when `ctx.tenantId` is missing, unless the call goes through `crossTenant()`.
    - Database failures throw `DatabaseError`.
    - Migrations are generated from `defineTable` schemas with `mariachi db generate`.
  - **Jobs**
    - `enqueue` and `enqueueWithDedup` take `ctx` first. Job data travels in a context envelope.
    - `start()` prunes schedules that the current process didn't register.
  - **Events**
    - `traceId` and `tenantId` travel on the envelope, not in the payload.
    - For at-least-once delivery, use the Redis Streams adapter or the outbox.
  - **Encryption**
    - Ciphertexts use the new `mx1:` envelope, which records the key id and supports associated data.
    - Values written by earlier versions can't be read. Decrypt them with the old version and re-encrypt them.
  - **Tenancy**
    - The authenticated tenant is authoritative. A header that names another tenant throws `tenancy/mismatch`, which maps to HTTP 403.
  - **`@mariachi/create` and the CLI**
    - Generators target the `src/` project layout created by `mariachi init` and use the current APIs.
    - The generator API is `generateEntity`, `generateService`, `generateController`, `generateJob` and `generateIntegration`.
    - The Handlebars dependency is removed.
    - `mariachi validate` rules have new names (list them with `mariachi validate --list`).
  - **Docs**
    - The docs are consolidated in `@mariachi/core/docs`, and the `.mariachi/` copies are removed.
    - The package catalog is generated from `package.json` metadata.

- 879b40f: Full-text search in Postgres, so search doesn't need a search server.
  - `createPostgresSearch(db)` from `@mariachi/search/postgres` is a `SearchClient` on the app's own
    database: the same indexes, typed fields, equality filters, sorting, facet counts, highlights
    and reindexing as the Typesense adapter, and it passes the same contract suite.
  - Indexing inside `withTransaction` commits or rolls back with the business write. A reindex
    replaces an index's documents in one transaction, and a search reads its page, total and facet
    counts from one snapshot.
  - **Tenant-scoped search.** `new DefaultSearch({ client, tenantScoped: true })` confines every
    call to the documents of `ctx.tenantId` and refuses a call without a tenant
    (`search/tenant-required`). It uses the new optional `SearchClient.forTenant(id)`, which the
    Postgres and memory adapters have. Without the option nothing changes.
  - Matching is by whole words in any order, with the last word as a prefix. `{ language:
'english' }` (or any text search configuration) adds stemming. There is no typo tolerance: use
    Typesense when you need it.
  - New tables `mariachi_search_indexes` and `mariachi_search_documents` in
    `@mariachi/search/schema`. Add them to your schema file and migrate to use the adapter; the
    migration creates their GIN indexes. Apps that don't use the adapter need nothing.
  - `@mariachi/database`: a `column.tsvector()` type and `index(...).using('gin' | 'gist' | 'brin' |
'hash')`, which the Postgres compiler turns into the matching DDL.

  **Changed:** the memory search adapter's `reindexAlias` now replaces the index's documents in
  place; it no longer makes a second collection named `<alias>_<timestamp>`.

### Patch Changes

- f01fda6: `DrizzleRepository.updateWhere` refuses an empty filter (`{}`, `[]`, or only `undefined` values) with
  `database/unsafe-operation`, as `deleteWhere` does. Its check looked at the combined condition, which
  always holds the tenant and soft-delete clauses, so on a tenant-scoped or soft-delete table an empty
  filter updated every row in the tenant, or in every tenant through `crossTenant()` on a soft-delete
  table. `TestRepository` now refuses an empty filter in `updateWhere`
  and `deleteWhere` too.
- Updated dependencies [2fd4011]
- Updated dependencies [bb7f53a]
- Updated dependencies [44879db]
- Updated dependencies [6ad742b]
- Updated dependencies [92577a6]
- Updated dependencies [47f9687]
- Updated dependencies [da7d762]
- Updated dependencies [662ccc5]
- Updated dependencies [fcdeb4e]
- Updated dependencies [ea2f8fc]
- Updated dependencies [662ccc5]
- Updated dependencies [879b40f]
  - @mariachi/core@0.1.0
  - @mariachi/database@0.1.0
