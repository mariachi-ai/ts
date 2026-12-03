import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createContext, type Logger } from '@mariachi/core';
import {
  DefaultWorkflows,
  MemoryWorkflowAdapter,
  WORKFLOW_MAX_STEPS,
  createWorkflowEngine,
  defineWorkflow,
  parseDurationMs,
  type WorkflowHistoryEvent,
} from './index';
import { createControllableClock, runWorkflowConformanceSuite, waitForRunState } from './conformance/index';

const logger: Logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };

runWorkflowConformanceSuite(
  'memory',
  async () => {
    const clock = createControllableClock();
    const events: WorkflowHistoryEvent[] = [];
    const backend = new MemoryWorkflowAdapter(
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

describe('@mariachi/workflows core', () => {
  it('parses duration strings and numbers', () => {
    expect(parseDurationMs(500)).toBe(500);
    expect(parseDurationMs('250ms')).toBe(250);
    expect(parseDurationMs('30s')).toBe(30_000);
    expect(parseDurationMs('20m')).toBe(1_200_000);
    expect(parseDurationMs('2h')).toBe(7_200_000);
    expect(parseDurationMs('3d')).toBe(259_200_000);
    expect(() => parseDurationMs('bad')).toThrow(/Invalid duration/);
  });

  it('DefaultWorkflows wraps backend with Mariachi context propagation and catchable step failures', async () => {
    const clock = createControllableClock();
    const backend = createWorkflowEngine({ adapter: 'memory', clock, pollIntervalMs: 10 }, logger);
    const workflows = new DefaultWorkflows({ backend }, { logger });

    const releaseWf = defineWorkflow({
      name: 'environment.release',
      version: 1,
      input: z.object({ envId: z.string() }),
      async run(ctx, input) {
        let rolledBack = false;
        try {
          await ctx.step('deploy', () => {
            throw new Error('health check failed');
          });
        } catch {
          rolledBack = await ctx.step('rollback', () => true);
        }
        return { envId: input.envId, rolledBack };
      },
    });

    workflows.registerWorkflow(releaseWf);
    await workflows.startWorker();

    const ctx = createContext({ tenantId: 'tn_acme', logger });
    const runId = await workflows.start(ctx, releaseWf, { envId: 'env_1' });
    const done = await waitForRunState({ backend, clock, events: [] }, runId, 'completed');
    expect(done.output).toEqual({ envId: 'env_1', rolledBack: true });
    expect(done.scope.tenantId).toBe('tn_acme');
    await workflows.disconnect();
  });

  it('enforces the 1,000 step limit per run', async () => {
    const clock = createControllableClock();
    const backend = new MemoryWorkflowAdapter({ clock, pollIntervalMs: 5 }, logger);
    const wf = defineWorkflow({
      name: 'test.too-many-steps',
      version: 1,
      input: z.object({}),
      async run(ctx) {
        for (let i = 0; i <= WORKFLOW_MAX_STEPS; i++) {
          ctx.now();
        }
        return { ok: true };
      },
    });
    backend.registerWorkflow(wf);
    await backend.startWorker();

    const { runId } = await backend.start(wf, {});
    const failed = await waitForRunState({ backend, clock, events: [] }, runId, 'failed');
    expect(failed.error?.code).toBe('workflows/max-steps-exceeded');
    await backend.disconnect();
  });
});
