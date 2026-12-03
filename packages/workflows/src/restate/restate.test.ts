import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Logger } from '@mariachi/core';
import { defineWorkflow, type WorkflowHistoryEvent } from '../index';
import { createControllableClock, runWorkflowConformanceSuite } from '../conformance/index';
import { RestateHttpTransport, RestateWorkflowAdapter, createRestateWorkflowEngine } from './index';

const logger: Logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };

runWorkflowConformanceSuite(
  'restate (embedded)',
  async () => {
    const clock = createControllableClock();
    const events: WorkflowHistoryEvent[] = [];
    const backend = createRestateWorkflowEngine(
      {
        clock,
        pollIntervalMs: 10,
        historySink: { record: (e) => { events.push(e); } },
      },
      logger,
    );
    return {
      backend,
      clock,
      events,
      tick: async () => {
        await backend.tick();
      },
      restartWorker: async () => {
        await backend.stopWorker();
        await backend.startWorker();
      },
      cleanup: async () => {
        await backend.disconnect();
      },
    };
  },
  { describe, it, expect } as never,
);

describe('RestateHttpTransport', () => {
  it('sends keyed ingress invocations with idempotency-key, signals, and admin cancellations', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return new Response(JSON.stringify({ invocationId: 'inv_123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const transport = new RestateHttpTransport({
      ingressUrl: 'http://restate.internal:8080',
      adminUrl: 'http://restate.internal:9070',
      serviceName: 'EnsembleOrchestrator',
      authToken: 'secret-token',
      fetch: mockFetch,
    });

    const adapter = new RestateWorkflowAdapter({ transport }, logger);
    const wf = defineWorkflow({
      name: 'environment.release',
      version: 1,
      input: z.object({ envId: z.string() }),
      async run() {
        return { ok: true };
      },
    });
    adapter.registerWorkflow(wf);

    const started = await adapter.start(wf, { envId: 'env_1' }, { key: 'env_1', idempotencyKey: 'rel-42' });
    await adapter.signal(started.runId, 'health-ok', { healthy: true });
    await adapter.cancel(started.runId, 'abort');
    const healthy = await adapter.isHealthy();

    expect(healthy).toBe(true);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toContain('/EnsembleOrchestrator/');
    expect(calls[0].url).toContain('/run/send');
    expect(calls[0].headers['idempotency-key']).toBe('rel-42');
    expect(calls[0].headers.authorization).toBe('Bearer secret-token');
    expect(calls[1].url).toContain('/signal');
    expect(calls[2].url).toContain('/cancel');
    expect(calls[3].method).toBe('DELETE');
    expect(calls[3].url).toBe('http://restate.internal:9070/invocations/inv_123?mode=cancel');
    expect(calls[4].url).toBe('http://restate.internal:9070/health');
  });
});
