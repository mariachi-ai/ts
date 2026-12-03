---
"@mariachi/workflows": minor
---

New package: `@mariachi/workflows`. Durable, ctx-first workflows (`defineWorkflow` with `ctx.step`,
`ctx.sleep`, `ctx.waitForSignal`, `ctx.now`, `ctx.uuid`) on a deterministic replay engine, with memory,
Postgres, Restate and HTTP engines. Postgres runs claim keyed work in FIFO order, with strictly monotonic ids.
