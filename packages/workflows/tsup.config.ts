import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    schema: 'src/schema.ts',
    postgres: 'src/postgres/index.ts',
    restate: 'src/restate/index.ts',
    http: 'src/http/index.ts',
    conformance: 'src/conformance/index.ts',
  },
  external: ['@mariachi/database-postgres', '@restatedev/restate-sdk', 'drizzle-orm'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  shims: true,
  splitting: false,
});
