import { z } from 'zod';
import { WorkflowsError } from '@mariachi/core';
import { defineWorkflow } from '../define';
import {
  WORKFLOW_MAX_STEP_BYTES,
  type WorkflowBackend,
  type WorkflowClock,
  type WorkflowHistoryEvent,
  type WorkflowRunRecord,
  type WorkflowRunState,
} from '../types';

export interface ControllableClock extends WorkflowClock {
  set(date: Date): void;
  advanceMs(ms: number): void;
}

export function createControllableClock(initial = new Date('2026-12-03T12:00:00.000Z')): ControllableClock {
  let current = initial.getTime();
  return {
    now: () => new Date(current),
    set(date: Date) {
      current = date.getTime();
    },
    advanceMs(ms: number) {
      current += ms;
    },
  };
}

export interface ConformanceHarness {
  backend: WorkflowBackend;
  clock: ControllableClock;
  events: WorkflowHistoryEvent[];
  /** Advances work / timers one turn if needed. */
  tick?: () => Promise<void>;
  /** Stops and restarts the worker (simulating process restart while preserving durable state). */
  restartWorker?: () => Promise<void>;
  /** Cleans up resources after the test. */
  cleanup?: () => Promise<void>;
}

export interface ConformanceRunner {
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => Promise<void> | void) => void;
  expect: (value: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeNull(): void;
    toContain(item: unknown): void;
    toBeGreaterThanOrEqual(n: number): void;
    toBeLessThanOrEqual(n: number): void;
  };
}

export async function waitForRunState(
  harness: ConformanceHarness,
  runId: string,
  target: WorkflowRunState | WorkflowRunState[],
  timeoutMs = 5_000,
): Promise<WorkflowRunRecord> {
  const targets = Array.isArray(target) ? target : [target];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await harness.tick?.();
    const run = await harness.backend.get(runId);
    if (run && targets.includes(run.state)) {
      return run;
    }
    if (Date.now() > deadline) {
      throw new WorkflowsError(
        'workflows/test-timeout',
        `Timed out waiting for run "${runId}" to reach [${targets.join(', ')}]; last state: ${run?.state ?? 'missing'}`,
      );
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

/**
 * Shared durable workflows conformance suite (Spec §7).
 * Every adapter (memory, Postgres, Restate, future Temporal/DBOS) runs this exact suite.
 */
export function runWorkflowConformanceSuite(
  adapterName: string,
  createHarness: () => Promise<ConformanceHarness>,
  runner: ConformanceRunner,
): void {
  const { describe, it, expect } = runner;

  describe(`workflow conformance: ${adapterName}`, () => {
    it('resumes after crash/restart mid-run without re-running completed steps', async () => {
      const h = await createHarness();
      try {
        let step1Count = 0;
        let step2Count = 0;
        let failOnce = true;

        const wf = defineWorkflow({
          name: 'conformance.crash-resume',
          version: 1,
          input: z.object({ value: z.number() }),
          async run(ctx, input) {
            const a = await ctx.step('step-1', () => {
              step1Count++;
              return input.value + 10;
            });
            const b = await ctx.step(
              'step-2',
              () => {
                step2Count++;
                if (failOnce) {
                  failOnce = false;
                  throw new WorkflowsError('workflows/simulated-crash', 'simulated mid-step crash');
                }
                return a * 2;
              },
              { retries: 2, delay: '10ms', backoff: 'fixed' },
            );
            return { total: b };
          },
        });

        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const { runId } = await h.backend.start(wf, { value: 5 });
        // Wait until step-2 schedules retry, then simulate worker restart and advance clock
        await waitForRunState(h, runId, 'sleeping');
        if (h.restartWorker) {
          await h.restartWorker();
        }
        h.clock.advanceMs(50);

        const done = await waitForRunState(h, runId, 'completed');
        expect(done.output).toEqual({ total: 30 });
        expect(step1Count).toBe(1);
        expect(step2Count).toBe(2);
      } finally {
        await h.cleanup?.();
      }
    });

    it('deduplicates starts with the same idempotencyKey and runs steps once', async () => {
      const h = await createHarness();
      try {
        let runs = 0;
        const wf = defineWorkflow({
          name: 'conformance.idempotency',
          version: 1,
          input: z.object({ n: z.number() }),
          async run(ctx, input) {
            return await ctx.step('only-once', () => {
              runs++;
              return input.n * 3;
            });
          },
        });
        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const scope = { tenantId: 'tn_idem' };
        const first = await h.backend.start(wf, { n: 7 }, { idempotencyKey: 'req-123', scope });
        const second = await h.backend.start(wf, { n: 7 }, { idempotencyKey: 'req-123', scope });

        expect(first.deduped).toBe(false);
        expect(second.deduped).toBe(true);
        expect(second.runId).toBe(first.runId);

        const done = await waitForRunState(h, first.runId, 'completed');
        expect(done.output).toBe(21);
        expect(runs).toBe(1);
      } finally {
        await h.cleanup?.();
      }
    });

    it('sleep survives worker restart and resumes once due', async () => {
      const h = await createHarness();
      try {
        let beforeCount = 0;
        let afterCount = 0;
        const wf = defineWorkflow({
          name: 'conformance.sleep-restart',
          version: 1,
          input: z.object({}),
          async run(ctx) {
            await ctx.step('before', () => {
              beforeCount++;
              return 'ok';
            });
            await ctx.sleep('nap', '3d');
            await ctx.step('after', () => {
              afterCount++;
              return 'awake';
            });
            return { woke: true };
          },
        });

        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const { runId } = await h.backend.start(wf, {});
        await waitForRunState(h, runId, 'sleeping');
        expect(beforeCount).toBe(1);
        expect(afterCount).toBe(0);

        if (h.restartWorker) {
          await h.restartWorker();
        }
        // Still sleeping after 2 days
        h.clock.advanceMs(2 * 86_400_000);
        await h.tick?.();
        const stillSleeping = await h.backend.get(runId);
        expect(stillSleeping?.state).toBe('sleeping');
        expect(afterCount).toBe(0);

        // Advance past 3 days
        h.clock.advanceMs(2 * 86_400_000);
        const done = await waitForRunState(h, runId, 'completed');
        expect(done.output).toEqual({ woke: true });
        expect(beforeCount).toBe(1);
        expect(afterCount).toBe(1);
      } finally {
        await h.cleanup?.();
      }
    });

    it('keeps a signal sent before waitForSignal and delivers it immediately', async () => {
      const h = await createHarness();
      try {
        const wf = defineWorkflow({
          name: 'conformance.signal-buffered',
          version: 1,
          input: z.object({}),
          async run(ctx) {
            await ctx.sleep('prep', '1m');
            const approval = await ctx.waitForSignal<{ approvedBy: string }>('approval', { timeout: '10m' });
            return { approval };
          },
        });

        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const { runId } = await h.backend.start(wf, {});
        await waitForRunState(h, runId, 'sleeping');

        // Send signal BEFORE the workflow ever reaches waitForSignal
        await h.backend.signal(runId, 'approval', { approvedBy: 'alice' });

        // Now wake the sleep
        h.clock.advanceMs(120_000);
        const done = await waitForRunState(h, runId, 'completed');
        expect(done.output).toEqual({ approval: { approvedBy: 'alice' } });
      } finally {
        await h.cleanup?.();
      }
    });

    it('fires waitForSignal timeout and returns null when no signal arrives', async () => {
      const h = await createHarness();
      try {
        let rolledBack = false;
        const wf = defineWorkflow({
          name: 'conformance.signal-timeout',
          version: 1,
          input: z.object({}),
          async run(ctx) {
            const ok = await ctx.waitForSignal('health-ok', { timeout: '10m' });
            if (!ok) {
              await ctx.step('rollback', () => {
                rolledBack = true;
                return 'rolled-back';
              });
              return { state: 'rolled-back' };
            }
            return { state: 'ready' };
          },
        });

        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const { runId } = await h.backend.start(wf, {});
        await waitForRunState(h, runId, 'waiting');

        h.clock.advanceMs(11 * 60_000);
        const done = await waitForRunState(h, runId, 'completed');
        expect(done.output).toEqual({ state: 'rolled-back' });
        expect(rolledBack).toBe(true);
      } finally {
        await h.cleanup?.();
      }
    });

    it('stops a cancelled run at its next step boundary', async () => {
      const h = await createHarness();
      try {
        let step2Ran = false;
        const wf = defineWorkflow({
          name: 'conformance.cancel',
          version: 1,
          input: z.object({}),
          async run(ctx) {
            await ctx.step('step-1', () => 'done');
            await ctx.waitForSignal('proceed', { timeout: '1h' });
            await ctx.step('step-2', () => {
              step2Ran = true;
              return 'should-not-run';
            });
            return { ok: true };
          },
        });

        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const { runId } = await h.backend.start(wf, {});
        await waitForRunState(h, runId, 'waiting');

        const cancelled = await h.backend.cancel(runId, 'user requested stop');
        expect(cancelled).toBe(true);

        const final = await waitForRunState(h, runId, 'cancelled');
        expect(final.state).toBe('cancelled');
        expect(final.cancelReason).toBe('user requested stop');
        expect(step2Ran).toBe(false);
      } finally {
        await h.cleanup?.();
      }
    });

    it('holds at most one live run per key under concurrent starts and queues later runs behind it', async () => {
      const h = await createHarness();
      try {
        let activeCount = 0;
        let maxActive = 0;
        const order: string[] = [];

        const wf = defineWorkflow({
          name: 'conformance.keyed',
          version: 1,
          input: z.object({ label: z.string() }),
          async run(ctx, input) {
            await ctx.step('enter', () => {
              activeCount++;
              if (activeCount > maxActive) maxActive = activeCount;
              order.push(`start:${input.label}`);
              return true;
            });
            await ctx.waitForSignal('release');
            await ctx.step('exit', () => {
              order.push(`end:${input.label}`);
              activeCount--;
              return true;
            });
            return { label: input.label };
          },
        });

        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const scope = { workspaceId: 'ws_1', projectId: 'proj_1' };
        const r1 = await h.backend.start(wf, { label: 'first' }, { key: 'env-prod', scope });
        const r2 = await h.backend.start(wf, { label: 'second' }, { key: 'env-prod', scope });

        await waitForRunState(h, r1.runId, 'waiting');
        // Second run must still be queued while first is live
        await h.tick?.();
        const r2WhileR1Live = await h.backend.get(r2.runId, scope);
        expect(r2WhileR1Live?.state).toBe('queued');
        expect(maxActive).toBe(1);

        // Finish first run -> second run becomes active
        await h.backend.signal(r1.runId, 'release', { ok: true }, scope);
        await waitForRunState(h, r1.runId, 'completed');

        await waitForRunState(h, r2.runId, 'waiting');
        await h.backend.signal(r2.runId, 'release', { ok: true }, scope);
        await waitForRunState(h, r2.runId, 'completed');

        expect(maxActive).toBe(1);
        expect(order).toEqual(['start:first', 'end:first', 'start:second', 'end:second']);
      } finally {
        await h.cleanup?.();
      }
    });

    it('detects a nondeterministic workflow function and fails with nondeterministic', async () => {
      const h = await createHarness();
      try {
        let mutate = false;
        const wf = defineWorkflow({
          name: 'conformance.nondeterministic',
          version: 1,
          input: z.object({}),
          async run(ctx) {
            if (!mutate) {
              await ctx.step('step-a', () => 'a');
              await ctx.waitForSignal('go');
            } else {
              // Deliberately take a different step name on replay
              await ctx.step('step-b', () => 'b');
            }
            return { ok: true };
          },
        });

        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const { runId } = await h.backend.start(wf, {});
        await waitForRunState(h, runId, 'waiting');
        mutate = true;
        await h.backend.signal(runId, 'go', true);

        const failed = await waitForRunState(h, runId, 'failed');
        expect(failed.state).toBe('failed');
        expect(failed.error?.code).toBe('workflows/nondeterministic');
      } finally {
        await h.cleanup?.();
      }
    });

    it('drains version 1 runs on v1 while new runs start on version 2', async () => {
      const h = await createHarness();
      try {
        const v1 = defineWorkflow({
          name: 'conformance.versioned',
          version: 1,
          input: z.object({ x: z.number() }),
          async run(ctx, input) {
            await ctx.waitForSignal('go');
            const out = await ctx.step('calc', () => input.x + 1);
            return { version: 1, out };
          },
        });
        const v2 = defineWorkflow({
          name: 'conformance.versioned',
          version: 2,
          input: z.object({ x: z.number() }),
          async run(ctx, input) {
            const out = await ctx.step('calc', () => input.x + 100);
            return { version: 2, out };
          },
        });

        h.backend.registerWorkflow(v1);
        await h.backend.startWorker();

        const runV1 = await h.backend.start('conformance.versioned', { x: 5 });
        await waitForRunState(h, runV1.runId, 'waiting');

        // Deploy version 2 while v1 is still in flight
        h.backend.registerWorkflow(v2);

        const runV2 = await h.backend.start('conformance.versioned', { x: 5 });
        const doneV2 = await waitForRunState(h, runV2.runId, 'completed');
        expect(doneV2.workflowVersion).toBe(2);
        expect(doneV2.output).toEqual({ version: 2, out: 105 });

        // Drain v1 run
        await h.backend.signal(runV1.runId, 'go', true);
        const doneV1 = await waitForRunState(h, runV1.runId, 'completed');
        expect(doneV1.workflowVersion).toBe(1);
        expect(doneV1.output).toEqual({ version: 1, out: 6 });
      } finally {
        await h.cleanup?.();
      }
    });

    it('records deterministic now(), uuid(), logs, scope isolation, and matching history events', async () => {
      const h = await createHarness();
      try {
        const observedNow: string[] = [];
        const observedUuid: string[] = [];

        const wf = defineWorkflow({
          name: 'conformance.determinism-history',
          version: 1,
          input: z.object({}),
          async run(ctx) {
            const t1 = ctx.now().toISOString();
            const id1 = ctx.uuid();
            observedNow.push(t1);
            observedUuid.push(id1);
            ctx.log('starting step', { id1 });
            await ctx.step('first', () => ({ t1, id1 }));
            await ctx.sleep('pause', '1m');
            ctx.log('after sleep');
            return { t1, id1 };
          },
        });

        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const scopeA = { tenantId: 'tn_a', environment: 'production' };
        const scopeB = { tenantId: 'tn_b', environment: 'production' };
        const { runId } = await h.backend.start(wf, {}, { scope: scopeA });

        await waitForRunState(h, runId, 'sleeping');
        // Scope isolation check
        expect(await h.backend.get(runId, scopeB)).toBeNull();
        expect((await h.backend.list({ scope: scopeB })).length).toBe(0);

        h.clock.advanceMs(120_000);
        const done = await waitForRunState(h, runId, 'completed');

        // Replay must see the exact same now() and uuid()
        expect(new Set(observedNow).size).toBe(1);
        expect(new Set(observedUuid).size).toBe(1);
        expect(done.output).toEqual({ t1: observedNow[0], id1: observedUuid[0] });

        // History events match engine state
        const runEvents = h.events.filter((e) => (e.type === 'run.created' ? e.run.id === runId : e.runId === runId));
        const types = runEvents.map((e) => e.type);
        expect(types).toContain('run.created');
        expect(types).toContain('run.started');
        expect(types).toContain('step.completed');
        expect(types).toContain('timer.scheduled');
        expect(types).toContain('timer.fired');
        expect(types).toContain('log.recorded');
        expect(types).toContain('run.completed');
      } finally {
        await h.cleanup?.();
      }
    });

    it('rejects step results exceeding 256 KiB', async () => {
      const h = await createHarness();
      try {
        const wf = defineWorkflow({
          name: 'conformance.size-limit',
          version: 1,
          input: z.object({}),
          async run(ctx) {
            await ctx.step('huge', () => 'x'.repeat(WORKFLOW_MAX_STEP_BYTES + 1024));
            return { ok: true };
          },
        });

        h.backend.registerWorkflow(wf);
        await h.backend.startWorker();

        const { runId } = await h.backend.start(wf, {});
        const failed = await waitForRunState(h, runId, 'failed');
        expect(failed.state).toBe('failed');
        expect(failed.error?.code).toBe('workflows/step-result-too-large');
      } finally {
        await h.cleanup?.();
      }
    });
  });
}
