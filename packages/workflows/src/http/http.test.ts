import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Logger } from '@mariachi/core';
import { defineWorkflow, newWorkflowRunId } from '../index';
import { createControllableClock } from '../conformance/index';
import {
  WORKFLOW_HTTP_HEADERS,
  createHttpWorkflowEngine,
  signWorkflowStep,
  verifyWorkflowStepSignature,
  type WorkflowStepCallRequest,
} from './index';

const logger: Logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };

describe('@mariachi/workflows/http signature', () => {
  const secretA = 'whsec_test_secret_alpha_1234567890';
  const secretB = 'whsec_test_secret_beta_0987654321';
  const runId = newWorkflowRunId();

  it('verifies valid signatures and rotated dual secrets, rejecting tampered or stale ones', () => {
    const body = JSON.stringify({ runId, hello: 'world' });
    const now = 1_765_000_000;
    const call = { runId, stepSeq: '0', attempt: '1' };

    const sig = signWorkflowStep([secretB, secretA], call, body, now);
    expect(verifyWorkflowStepSignature(secretA, sig, call, body, now + 10)).toBe(true);
    expect(verifyWorkflowStepSignature(secretB, sig, call, body, now + 10)).toBe(true);
    expect(verifyWorkflowStepSignature([secretB, secretA], sig, call, body, now + 10)).toBe(true);

    // Tampered headers or body fail
    expect(verifyWorkflowStepSignature(secretA, sig, { ...call, stepSeq: '1' }, body, now)).toBe(false);
    expect(verifyWorkflowStepSignature(secretA, sig, { ...call, attempt: '2' }, body, now)).toBe(false);
    expect(verifyWorkflowStepSignature(secretA, sig, call, `${body} `, now)).toBe(false);
    // Stale timestamp (> 300s) fails
    expect(verifyWorkflowStepSignature(secretA, sig, call, body, now + 301)).toBe(false);
    // Ill-formed runId fails
    expect(verifyWorkflowStepSignature(secretA, sig, { ...call, runId: 'bad.id' }, body, now)).toBe(false);
  });
});

describe('HttpWorkflowAdapter', () => {
  it('declares workflows, calls control-plane routes, and drives every step protocol answer', async () => {
    const clock = createControllableClock(new Date('2026-12-03T12:00:00.000Z'));
    const secret = 'whsec_app_signing_secret_123456';
    const apiCalls: Array<{ method: string; url: string; body?: unknown; auth?: string }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      apiCalls.push({
        method: init?.method ?? 'GET',
        url,
        body,
        auth: (init?.headers as Record<string, string>)?.authorization,
      });
      if (url.endsWith('/runs') && init?.method === 'POST') {
        return new Response(JSON.stringify({ runId: newWorkflowRunId(), state: 'queued', deduped: false }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const adapter = createHttpWorkflowEngine(
      {
        url: 'https://automations.ensmbl.cloud/v1',
        apiKey: 'ens_jobs_testkey123',
        signingSecret: secret,
        clock,
        fetch: mockFetch,
      },
      logger,
    );

    let flakyFail = true;
    const onboard = defineWorkflow({
      name: 'onboard-customer',
      version: 1,
      input: z.object({ userId: z.string() }),
      async run(ctx, input) {
        const sent = await ctx.step(
          'send-welcome',
          () => {
            if (flakyFail) {
              flakyFail = false;
              throw new Error('smtp temporary error');
            }
            return { sentTo: input.userId };
          },
          { retries: 2, delay: '10s' },
        );
        await ctx.sleep('wait-3-days', '3d');
        const evt = await ctx.waitForSignal<{ projectId: string }>('first-project', { timeout: '7d' });
        return { sent, projectId: evt?.projectId ?? null };
      },
    });

    adapter.registerWorkflow(onboard);
    await adapter.startWorker();
    expect(apiCalls[0]).toMatchObject({
      method: 'PUT',
      url: 'https://automations.ensmbl.cloud/v1/definitions',
      body: { jobs: [], schedules: [], workflows: [{ name: 'onboard-customer', version: 1 }] },
      auth: 'Bearer ens_jobs_testkey123',
    });

    const started = await adapter.start(onboard, { userId: 'usr_1' }, { idempotencyKey: 'onb-1' });
    expect(apiCalls[1].method).toBe('POST');
    expect(apiCalls[1].url).toBe('https://automations.ensmbl.cloud/v1/workflows/onboard-customer/runs');

    const sendStepCall = async (reqBody: WorkflowStepCallRequest, stepSeq = '0', attempt = '1') => {
      const raw = JSON.stringify(reqBody);
      const t = Math.floor(clock.now().getTime() / 1000);
      const sig = signWorkflowStep([secret], { runId: reqBody.runId, stepSeq, attempt }, raw, t);
      return adapter.handleStepRequest({
        workflowName: 'onboard-customer',
        headers: {
          [WORKFLOW_HTTP_HEADERS.runId]: reqBody.runId,
          [WORKFLOW_HTTP_HEADERS.stepSeq]: stepSeq,
          [WORKFLOW_HTTP_HEADERS.attempt]: attempt,
          [WORKFLOW_HTTP_HEADERS.signature]: sig,
        },
        rawBody: raw,
      });
    };

    const runId = started.runId;
    const baseReq: WorkflowStepCallRequest = {
      runId,
      workflow: 'onboard-customer',
      version: 1,
      input: { userId: 'usr_1' },
      traceId: '0123456789abcdef0123456789abcdef',
      now: clock.now().toISOString(),
      steps: [],
      signals: [],
    };

    // 1. First attempt fails (retryable)
    const r1 = await sendStepCall(baseReq, '0', '1');
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({
      step: { seq: 0, name: 'send-welcome', attempt: 1, retryable: true },
    });

    // 2. Retry succeeds
    const r2 = await sendStepCall(
      {
        ...baseReq,
        steps: [
          {
            seq: 0,
            name: 'send-welcome',
            kind: 'step',
            attempt: 1,
            maxAttempts: 3,
            state: 'retrying',
            startedAt: clock.now().toISOString(),
          },
        ],
      },
      '0',
      '2',
    );
    expect(r2.status).toBe(200);
    expect(r2.body).toMatchObject({
      step: { seq: 0, name: 'send-welcome', attempt: 2, result: { sentTo: 'usr_1' } },
    });

    // 3. Reaches sleep
    const r3 = await sendStepCall(
      {
        ...baseReq,
        steps: [
          {
            seq: 0,
            name: 'send-welcome',
            kind: 'step',
            attempt: 2,
            maxAttempts: 3,
            state: 'completed',
            result: { sentTo: 'usr_1' },
            startedAt: clock.now().toISOString(),
            finishedAt: clock.now().toISOString(),
          },
        ],
      },
      '1',
      '1',
    );
    expect(r3.status).toBe(200);
    expect(r3.body).toMatchObject({
      sleep: { seq: 1, name: 'wait-3-days' },
    });

    // 4. After sleep wakes, reaches waitForSignal
    clock.advanceMs(3 * 86_400_000 + 1000);
    const r4 = await sendStepCall(
      {
        ...baseReq,
        now: clock.now().toISOString(),
        steps: [
          {
            seq: 0,
            name: 'send-welcome',
            kind: 'step',
            attempt: 2,
            maxAttempts: 3,
            state: 'completed',
            result: { sentTo: 'usr_1' },
            startedAt: '2026-12-03T12:00:00.000Z',
            finishedAt: '2026-12-03T12:00:00.000Z',
          },
          {
            seq: 1,
            name: 'wait-3-days',
            kind: 'sleep',
            attempt: 1,
            maxAttempts: 1,
            state: 'waiting',
            wakeAt: '2026-12-06T12:00:00.000Z',
            startedAt: '2026-12-03T12:00:00.000Z',
          },
        ],
      },
      '2',
      '1',
    );
    expect(r4.status).toBe(200);
    expect(r4.body).toMatchObject({
      wait: { seq: 2, name: 'first-project' },
    });

    // 5. Signal delivered -> done!
    const r5 = await sendStepCall(
      {
        ...baseReq,
        now: clock.now().toISOString(),
        steps: [
          {
            seq: 0,
            name: 'send-welcome',
            kind: 'step',
            attempt: 2,
            maxAttempts: 3,
            state: 'completed',
            result: { sentTo: 'usr_1' },
            startedAt: '2026-12-03T12:00:00.000Z',
            finishedAt: '2026-12-03T12:00:00.000Z',
          },
          {
            seq: 1,
            name: 'wait-3-days',
            kind: 'sleep',
            attempt: 1,
            maxAttempts: 1,
            state: 'completed',
            startedAt: '2026-12-03T12:00:00.000Z',
            finishedAt: '2026-12-06T12:00:01.000Z',
          },
          {
            seq: 2,
            name: 'first-project',
            kind: 'signal',
            attempt: 1,
            maxAttempts: 1,
            state: 'waiting',
            startedAt: '2026-12-06T12:00:01.000Z',
          },
        ],
        signals: [
          {
            id: 'wfs_1',
            name: 'first-project',
            payload: { projectId: 'proj_99' },
            receivedAt: clock.now().toISOString(),
          },
        ],
      },
      '2',
      '1',
    );
    expect(r5.status).toBe(200);
    expect(r5.body).toMatchObject({
      done: { result: { sent: { sentTo: 'usr_1' }, projectId: 'proj_99' } },
      consumedSignals: [{ signalId: 'wfs_1', seq: 2, name: 'first-project' }],
    });

    // 6. Invalid signature rejected with 401
    const badSig = await adapter.handleStepRequest({
      workflowName: 'onboard-customer',
      headers: {
        [WORKFLOW_HTTP_HEADERS.runId]: runId,
        [WORKFLOW_HTTP_HEADERS.stepSeq]: '0',
        [WORKFLOW_HTTP_HEADERS.attempt]: '1',
        [WORKFLOW_HTTP_HEADERS.signature]: `t=1,v1=${'0'.repeat(64)}`,
      },
      rawBody: JSON.stringify(baseReq),
    });
    expect(badSig.status).toBe(401);
  });
});
