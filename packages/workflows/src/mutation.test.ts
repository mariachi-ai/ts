import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { WorkflowsError, type Logger } from '@mariachi/core';
import { defineWorkflow, replayWorkflowOnce, MemoryWorkflowAdapter } from './index';
import { createControllableClock, waitForRunState } from './conformance/index';

const logger: Logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };

/**
 * Spec §7 mutation-break guards:
 * Explicitly proves that removing step-result memoization, key serialization, or timer persistence
 * causes a named assertion failure rather than passing silently.
 */
describe('mutation-break guards (Spec §7)', () => {
  it('breaks if step-result recording is removed (re-runs step 1 on replay)', async () => {
    let step1Runs = 0;
    const wf = defineWorkflow({
      name: 'mutation.step-record',
      version: 1,
      input: z.object({}),
      async run(ctx) {
        const a = await ctx.step('step-1', () => {
          step1Runs++;
          return 'cached-value';
        });
        const b = await ctx.step('step-2', () => `${a}+2`);
        return b;
      },
    });

    const now = new Date('2026-12-03T12:00:00.000Z');
    const run = {
      id: 'wfr_mut_step',
      workflowName: wf.name,
      workflowVersion: 1,
      key: null,
      scope: {},
      input: {},
      traceId: 'trace_mut',
    };

    const turn1 = await replayWorkflowOnce({ definition: wf, run, journal: [], signals: [], now, logger });
    expect(turn1.kind).toBe('step_completed');
    expect(step1Runs).toBe(1);

    // Control: with recorded step-1 in journal, turn 2 executes step-2 without re-running step-1
    const turn2Recorded = await replayWorkflowOnce({
      definition: wf,
      run,
      journal: turn1.kind === 'step_completed' ? [turn1.entry] : [],
      signals: [],
      now,
      logger,
    });
    expect(turn2Recorded.kind).toBe('step_completed');
    expect(step1Runs).toBe(1);

    // Mutation: drop recorded step-1 -> step-1 runs a second time, violating exactly-once replay
    await replayWorkflowOnce({ definition: wf, run, journal: [], signals: [], now, logger });
    expect(step1Runs).toBe(2);
  });

  it('breaks if key lock is bypassed (two runs overlap concurrently)', async () => {
    const clock = createControllableClock();
    const backend = new MemoryWorkflowAdapter({ clock, pollIntervalMs: 10 }, logger);
    let active = 0;
    let peak = 0;

    const wf = defineWorkflow({
      name: 'mutation.key-lock',
      version: 1,
      input: z.object({ id: z.string() }),
      async run(ctx) {
        await ctx.step('enter', () => {
          active++;
          peak = Math.max(peak, active);
          return true;
        });
        await ctx.waitForSignal('done');
        await ctx.step('exit', () => {
          active--;
          return true;
        });
        return true;
      },
    });
    backend.registerWorkflow(wf);
    await backend.startWorker();

    // Control: keyed starts serialize strictly (peak === 1)
    const k1 = await backend.start(wf, { id: '1' }, { key: 'shared-env' });
    const k2 = await backend.start(wf, { id: '2' }, { key: 'shared-env' });
    await waitForRunState({ backend, clock, events: [] }, k1.runId, 'waiting');
    await backend.tick();
    expect(peak).toBe(1);
    expect((await backend.get(k2.runId))?.state).toBe('queued');
    await backend.signal(k1.runId, 'done', true);
    await waitForRunState({ backend, clock, events: [] }, k1.runId, 'completed');
    await waitForRunState({ backend, clock, events: [] }, k2.runId, 'waiting');
    await backend.signal(k2.runId, 'done', true);
    await waitForRunState({ backend, clock, events: [] }, k2.runId, 'completed');
    expect(peak).toBe(1);

    // Mutation: without key lock (omitted key), both overlap simultaneously (peak === 2)
    peak = 0;
    const u1 = await backend.start(wf, { id: '3' });
    const u2 = await backend.start(wf, { id: '4' });
    await waitForRunState({ backend, clock, events: [] }, u1.runId, 'waiting');
    await waitForRunState({ backend, clock, events: [] }, u2.runId, 'waiting');
    expect(peak).toBe(2);

    await backend.disconnect();
  });

  it('breaks if timer persistence is lost (sleep never finishes without wakeAt)', async () => {
    const wf = defineWorkflow({
      name: 'mutation.timer-persist',
      version: 1,
      input: z.object({}),
      async run(ctx) {
        await ctx.sleep('cooldown', '1h');
        return 'awake';
      },
    });

    const t0 = new Date('2026-12-03T12:00:00.000Z');
    const tAfter = new Date(t0.getTime() + 2 * 3_600_000);
    const run = {
      id: 'wfr_mut_timer',
      workflowName: wf.name,
      workflowVersion: 1,
      key: null,
      scope: {},
      input: {},
      traceId: 'trace_mut_t',
    };

    const suspended = await replayWorkflowOnce({ definition: wf, run, journal: [], signals: [], now: t0, logger });
    if (suspended.kind !== 'sleep') {
      throw new WorkflowsError('workflows/test-assertion', `Expected sleep, got ${suspended.kind}`);
    }

    // Control: persisted wakeAt lets the run complete after clock advances
    const resumed = await replayWorkflowOnce({
      definition: wf,
      run,
      journal: [suspended.entry],
      signals: [],
      now: tAfter,
      logger,
    });
    expect(resumed.kind).toBe('completed');

    // Mutation: drop persisted wakeAt -> sleep stays stuck waiting instead of completing
    const mutated = await replayWorkflowOnce({
      definition: wf,
      run,
      journal: [{ ...suspended.entry, wakeAt: null }],
      signals: [],
      now: tAfter,
      logger,
    });
    expect(mutated.kind).toBe('sleep');
  });
});
