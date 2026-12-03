import { fromZodError, WorkflowsError, type Logger } from '@mariachi/core';
import { normalizeScope } from '../ids';
import { WorkflowRegistry } from '../registry';
import { replayWorkflowOnce } from '../replay';
import {
  systemWorkflowClock,
  type WorkflowBackend,
  type WorkflowClock,
  type WorkflowDefinition,
  type WorkflowEngineConfig,
  type WorkflowHistorySink,
  type WorkflowListFilter,
  type WorkflowRunRecord,
  type WorkflowRunState,
  type WorkflowScope,
  type WorkflowSignalRecord,
  type WorkflowStartOptions,
  type WorkflowStartResult,
  type WorkflowStepRecord,
} from '../types';
import {
  WORKFLOW_STEP_PATH_PREFIX,
  workflowStepCallRequestSchema,
  type WireStepEntry,
  type WorkflowStepCallResponse,
} from './protocol';
import {
  WORKFLOW_HTTP_HEADERS,
  WORKFLOW_SIGNATURE_TOLERANCE_SECONDS,
  signWorkflowStep,
  verifyWorkflowStepSignature,
} from './signature';

export {
  WORKFLOW_HTTP_HEADERS,
  WORKFLOW_SIGNATURE_TOLERANCE_SECONDS,
  WORKFLOW_STEP_PATH_PREFIX,
  signWorkflowStep,
  verifyWorkflowStepSignature,
  workflowStepCallRequestSchema,
};
export {
  workflowStepCallResponseSchema,
  wireErrorInfoSchema,
  wireStepEntrySchema,
  wireSignalEntrySchema,
  wireLogEntrySchema,
  type WorkflowStepCallRequest,
  type WorkflowStepCallResponse,
  type WireStepEntry,
  type WireSignalEntry,
  type WireLogEntry,
} from './protocol';

export interface HttpWorkflowConfig extends Omit<WorkflowEngineConfig, 'adapter'> {
  /** Base URL of the remote workflow engine API (e.g. "https://automations.ensmbl.cloud/v1"). */
  url: string;
  /** Bearer API key authenticating start/signal/cancel/declare requests. */
  apiKey: string;
  /** Signing secret (or [new, old] during rotation) verifying incoming step execution calls. */
  signingSecret: string | readonly string[];
  /** Custom fetch implementation (defaults to global fetch). */
  fetch?: typeof fetch;
  /** Request timeout in ms for control-plane calls. Default 15_000ms. */
  requestTimeoutMs?: number;
  /** Optional path prefix for app step handlers. Default "/_ensemble/workflows". */
  stepPathPrefix?: string;
}

/** Framework-neutral incoming HTTP request for `POST /_ensemble/workflows/<name>`. */
export interface WorkflowStepHttpRequest {
  headers: Record<string, string | string[] | undefined>;
  /** Exact raw request body bytes or string; signature verification covers these exact bytes. */
  rawBody: Buffer | Uint8Array | string;
  /** Optional workflow name extracted from URL path (checked against payload.workflow if given). */
  workflowName?: string;
}

export interface WorkflowStepHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: WorkflowStepCallResponse | { error: { code: string; message: string } };
}

function getHeader(headers: WorkflowStepHttpRequest['headers'], name: string): string | undefined {
  const want = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === want) {
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

function toWireStep(entry: WorkflowStepRecord): WireStepEntry {
  return {
    seq: entry.seq,
    name: entry.name,
    kind: entry.kind,
    attempt: entry.attempt,
    maxAttempts: entry.maxAttempts,
    state: entry.state,
    ...(entry.result !== undefined ? { result: entry.result } : {}),
    ...(entry.error !== undefined ? { error: { message: entry.error.message, ...(entry.error.code ? { code: entry.error.code } : {}) } } : {}),
    ...(entry.wakeAt !== undefined ? { wakeAt: entry.wakeAt ? entry.wakeAt.toISOString() : null } : {}),
    startedAt: entry.startedAt.toISOString(),
    ...(entry.finishedAt !== undefined ? { finishedAt: entry.finishedAt ? entry.finishedAt.toISOString() : null } : {}),
  };
}

function mapRemoteRun(raw: Record<string, unknown>): WorkflowRunRecord {
  return {
    id: String(raw.id ?? raw.runId),
    workflowName: String(raw.workflowName ?? raw.workflow ?? ''),
    workflowVersion: Number(raw.workflowVersion ?? raw.version ?? 1),
    key: raw.key == null ? null : String(raw.key),
    idempotencyKey: raw.idempotencyKey == null ? null : String(raw.idempotencyKey),
    scope: normalizeScope((raw.scope as WorkflowScope | undefined) ?? {}),
    input: raw.input ?? null,
    output: raw.output,
    error: raw.error as WorkflowRunRecord['error'],
    state: String(raw.state ?? 'queued') as WorkflowRunState,
    cancelReason: raw.cancelReason == null ? null : String(raw.cancelReason),
    traceId: String(raw.traceId ?? ''),
    createdAt: raw.createdAt ? new Date(String(raw.createdAt)) : new Date(0),
    startedAt: raw.startedAt ? new Date(String(raw.startedAt)) : null,
    finishedAt: raw.finishedAt ? new Date(String(raw.finishedAt)) : null,
    updatedAt: raw.updatedAt ? new Date(String(raw.updatedAt)) : new Date(0),
  };
}

/**
 * Neutral HTTP workflow adapter:
 * - Declares workflows to a remote workflow engine (`PUT /definitions`),
 * - Starts, signals, cancels, and inspects runs over HTTP (`/workflows/...`),
 * - Handles incoming signed step-execution calls (`handleStepRequest`), replaying the registered
 *   workflow against the journal supplied by the orchestrator and returning one of the 5 protocol
 *   answers (`step`, `sleep`, `wait`, `done`, `failed`, plus `cancelled`).
 *
 * Designed to pair seamlessly with Ensemble Automations while keeping `@mariachi/workflows`
 * completely vendor-neutral.
 */
export class HttpWorkflowAdapter implements WorkflowBackend {
  readonly stepPathPrefix: string;
  private readonly registry = new WorkflowRegistry();
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly signingSecrets: readonly string[];
  private readonly fetchImpl: typeof fetch;
  private readonly clock: WorkflowClock;
  private readonly requestTimeoutMs: number;
  private historySink?: WorkflowHistorySink;

  constructor(
    private readonly config: HttpWorkflowConfig,
    private readonly logger: Logger,
  ) {
    this.baseUrl = config.url.replace(/\/+$/, '');
    this.apiKey = config.apiKey;
    this.signingSecrets = typeof config.signingSecret === 'string' ? [config.signingSecret] : [...config.signingSecret];
    this.fetchImpl = config.fetch ?? globalThis.fetch;
    this.clock = config.clock ?? systemWorkflowClock;
    this.requestTimeoutMs = config.requestTimeoutMs ?? 15_000;
    this.stepPathPrefix = config.stepPathPrefix ?? WORKFLOW_STEP_PATH_PREFIX;
    this.historySink = config.historySink;
  }

  setHistorySink(sink: WorkflowHistorySink | undefined): void {
    this.historySink = sink;
  }

  registerWorkflow<TInput, TOutput>(definition: WorkflowDefinition<TInput, TOutput>): void {
    this.registry.register(definition);
  }

  listRegisteredDefinitions(): Array<{ name: string; version: number }> {
    return this.registry.listDefinitions();
  }

  private async callApi(method: string, path: string, body?: unknown): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    timer.unref?.();
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new WorkflowsError(
        'workflows/http-request-failed',
        `HTTP workflow request ${method} ${path} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** Declares registered workflows to the remote endpoint (`PUT /definitions`). */
  async declareDefinitions(extra?: { jobs?: unknown[]; schedules?: unknown[] }): Promise<void> {
    const workflows = this.registry.listDefinitions();
    const res = await this.callApi('PUT', '/definitions', {
      jobs: extra?.jobs ?? [],
      schedules: extra?.schedules ?? [],
      workflows,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new WorkflowsError(
        'workflows/http-declare-failed',
        `Declaring workflow definitions failed (${res.status}): ${text.slice(0, 300)}`,
      );
    }
  }

  async start<TInput, TOutput>(
    workflow: WorkflowDefinition<TInput, TOutput> | string,
    input: TInput,
    options: WorkflowStartOptions = {},
  ): Promise<WorkflowStartResult> {
    const name = typeof workflow === 'string' ? workflow : workflow.name;
    const requestedVersion = options.version ?? (typeof workflow === 'string' ? undefined : workflow.version);
    const localDef = this.registry.get(name, requestedVersion);
    let validatedInput: unknown = input;
    if (localDef) {
      const parsed = localDef.input.safeParse(input);
      if (!parsed.success) {
        throw fromZodError(parsed.error, `Invalid input for workflow "${localDef.name}"`);
      }
      validatedInput = parsed.data;
    }

    const res = await this.callApi('POST', `/workflows/${encodeURIComponent(name)}/runs`, {
      input: validatedInput,
      ...(requestedVersion !== undefined ? { version: requestedVersion } : {}),
      ...(options.key !== undefined ? { key: options.key } : {}),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new WorkflowsError(
        'workflows/http-start-failed',
        `Starting remote workflow "${name}" failed (${res.status}): ${text.slice(0, 300)}`,
      );
    }

    const data = (await res.json()) as { runId: string; deduped?: boolean; state?: WorkflowRunState };
    return {
      runId: data.runId,
      deduped: Boolean(data.deduped),
      state: data.state ?? 'queued',
    };
  }

  async signal(runId: string, name: string, payload?: unknown): Promise<void> {
    const res = await this.callApi(
      'POST',
      `/workflows/runs/${encodeURIComponent(runId)}/signals/${encodeURIComponent(name)}`,
      { payload: payload === undefined ? null : payload },
    );
    if (res.status === 404) {
      throw new WorkflowsError('workflows/not-found', `Workflow run "${runId}" not found`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new WorkflowsError(
        'workflows/http-signal-failed',
        `Signalling workflow run "${runId}" failed (${res.status}): ${text.slice(0, 300)}`,
      );
    }
  }

  async cancel(runId: string, reason?: string): Promise<boolean> {
    const res = await this.callApi(
      'DELETE',
      `/workflows/runs/${encodeURIComponent(runId)}`,
      reason ? { reason } : undefined,
    );
    if (res.status === 404 || res.status === 409) return false;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new WorkflowsError(
        'workflows/http-cancel-failed',
        `Cancelling workflow run "${runId}" failed (${res.status}): ${text.slice(0, 300)}`,
      );
    }
    return true;
  }

  async get(runId: string): Promise<WorkflowRunRecord | null> {
    const res = await this.callApi('GET', `/workflows/runs/${encodeURIComponent(runId)}`);
    if (res.status === 404) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new WorkflowsError(
        'workflows/http-get-failed',
        `Fetching workflow run "${runId}" failed (${res.status}): ${text.slice(0, 300)}`,
      );
    }
    const raw = (await res.json()) as Record<string, unknown>;
    return mapRemoteRun(raw);
  }

  async list(filter: WorkflowListFilter = {}): Promise<WorkflowRunRecord[]> {
    const params = new URLSearchParams();
    if (filter.workflowName) params.set('workflow', filter.workflowName);
    if (filter.key) params.set('key', filter.key);
    if (filter.state) params.set('state', Array.isArray(filter.state) ? filter.state.join(',') : filter.state);
    if (filter.limit !== undefined) params.set('limit', String(filter.limit));
    if (filter.offset !== undefined) params.set('offset', String(filter.offset));
    const qs = params.toString();
    const res = await this.callApi('GET', `/workflows/runs${qs ? `?${qs}` : ''}`);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new WorkflowsError(
        'workflows/http-list-failed',
        `Listing workflow runs failed (${res.status}): ${text.slice(0, 300)}`,
      );
    }
    const raw = (await res.json()) as { runs?: Record<string, unknown>[] } | Record<string, unknown>[];
    const items = Array.isArray(raw) ? raw : (raw.runs ?? []);
    return items.map(mapRemoteRun);
  }

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}

  async startWorker(): Promise<void> {
    if (this.registry.listDefinitions().length > 0) {
      await this.declareDefinitions();
    }
  }

  async stopWorker(): Promise<void> {}

  async isHealthy(): Promise<boolean> {
    try {
      const res = await this.callApi('GET', '/workflows/runs?limit=1');
      return res.ok || res.status === 401 || res.status === 403;
    } catch {
      return false;
    }
  }

  /**
   * Handles a signed `POST /_ensemble/workflows/<name>` step-driver call from the remote engine.
   * Replays the registered workflow against the recorded journal and returns at most one new step,
   * sleep, signal wait, completion, failure, or cancellation.
   */
  async handleStepRequest(req: WorkflowStepHttpRequest): Promise<WorkflowStepHttpResponse> {
    const rawBytes = typeof req.rawBody === 'string' ? Buffer.from(req.rawBody, 'utf8') : req.rawBody;
    const nowSeconds = Math.floor(this.clock.now().getTime() / 1000);

    const runIdHeader = getHeader(req.headers, WORKFLOW_HTTP_HEADERS.runId);
    const stepSeqHeader = getHeader(req.headers, WORKFLOW_HTTP_HEADERS.stepSeq);
    const attemptHeader = getHeader(req.headers, WORKFLOW_HTTP_HEADERS.attempt);
    const sigHeader = getHeader(req.headers, WORKFLOW_HTTP_HEADERS.signature);

    const validSig = verifyWorkflowStepSignature(
      this.signingSecrets,
      sigHeader,
      { runId: runIdHeader, stepSeq: stepSeqHeader, attempt: attemptHeader },
      rawBytes,
      nowSeconds,
    );

    if (!validSig) {
      return {
        status: 401,
        headers: { 'content-type': 'application/json' },
        body: { error: { code: 'workflows/invalid-signature', message: 'Invalid or expired workflow step signature.' } },
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(Buffer.from(rawBytes).toString('utf8'));
    } catch {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { error: { code: 'workflows/invalid-request', message: 'Request body must be valid JSON.' } },
      };
    }

    const parsed = workflowStepCallRequestSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { error: { code: 'workflows/invalid-request', message: parsed.error.message.slice(0, 400) } },
      };
    }

    const payload = parsed.data;
    if (req.workflowName && req.workflowName !== payload.workflow) {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { error: { code: 'workflows/invalid-request', message: 'URL workflow name does not match body workflow.' } },
      };
    }

    if (payload.runId !== runIdHeader) {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { error: { code: 'workflows/invalid-request', message: 'Signed run id header does not match body runId.' } },
      };
    }

    const def = this.registry.get(payload.workflow, payload.version);
    if (!def) {
      return {
        status: 404,
        headers: { 'content-type': 'application/json' },
        body: {
          error: {
            code: 'workflows/not-found',
            message: `Workflow "${payload.workflow}@${payload.version}" is not registered on this app.`,
          },
        },
      };
    }

    const journal: WorkflowStepRecord[] = payload.steps.map((s) => ({
      runId: payload.runId,
      seq: s.seq,
      name: s.name,
      kind: s.kind,
      attempt: s.attempt,
      maxAttempts: s.maxAttempts,
      state: s.state,
      result: s.result,
      error: s.error,
      wakeAt: s.wakeAt ? new Date(s.wakeAt) : null,
      startedAt: new Date(s.startedAt),
      finishedAt: s.finishedAt ? new Date(s.finishedAt) : null,
      updatedAt: new Date(s.finishedAt ?? s.startedAt),
    }));

    const signals: WorkflowSignalRecord[] = payload.signals.map((s) => ({
      id: s.id,
      runId: payload.runId,
      name: s.name,
      payload: s.payload,
      receivedAt: new Date(s.receivedAt),
      consumedAt: s.consumedAt ? new Date(s.consumedAt) : null,
      consumedBySeq: s.consumedBySeq ?? null,
    }));

    const outcome = await replayWorkflowOnce({
      definition: def,
      run: {
        id: payload.runId,
        workflowName: payload.workflow,
        workflowVersion: payload.version,
        key: payload.key ?? null,
        scope: normalizeScope({}),
        input: payload.input,
        traceId: payload.traceId,
        cancelRequested: payload.cancelRequested,
        cancelReason: payload.cancelReason,
      },
      journal,
      signals,
      now: new Date(payload.now),
      logger: this.logger,
      defaultStepRetry: this.config.defaultStepRetry,
    });

    const extras = {
      ...(outcome.inlineEntries.length > 0 ? { inlineEntries: outcome.inlineEntries.map(toWireStep) } : {}),
      ...(outcome.consumedSignals.length > 0 ? { consumedSignals: outcome.consumedSignals } : {}),
      ...(outcome.logs.length > 0
        ? {
            logs: outcome.logs.map((l) => ({
              id: l.id,
              seq: l.seq,
              message: l.message,
              ...(l.fields ? { fields: l.fields } : {}),
              recordedAt: l.recordedAt.toISOString(),
            })),
          }
        : {}),
    };

    let responseBody: WorkflowStepCallResponse;
    switch (outcome.kind) {
      case 'step_completed':
        responseBody = {
          step: {
            seq: outcome.entry.seq,
            name: outcome.entry.name,
            attempt: outcome.entry.attempt,
            maxAttempts: outcome.entry.maxAttempts,
            result: outcome.entry.result ?? null,
          },
          ...extras,
        };
        break;
      case 'step_retrying':
        responseBody = {
          step: {
            seq: outcome.entry.seq,
            name: outcome.entry.name,
            attempt: outcome.entry.attempt,
            maxAttempts: outcome.entry.maxAttempts,
            error: { message: outcome.error.message, ...(outcome.error.code ? { code: outcome.error.code } : {}) },
            retryable: true,
            nextAttemptAt: outcome.nextAttemptAt.toISOString(),
          },
          ...extras,
        };
        break;
      case 'step_failed':
        responseBody = {
          step: {
            seq: outcome.entry.seq,
            name: outcome.entry.name,
            attempt: outcome.entry.attempt,
            maxAttempts: outcome.entry.maxAttempts,
            error: { message: outcome.error.message, ...(outcome.error.code ? { code: outcome.error.code } : {}) },
            retryable: false,
            nextAttemptAt: null,
          },
          ...extras,
        };
        break;
      case 'sleep':
        responseBody = {
          sleep: {
            seq: outcome.entry.seq,
            name: outcome.entry.name,
            until: outcome.wakeAt.toISOString(),
          },
          ...extras,
        };
        break;
      case 'wait_signal':
        responseBody = {
          wait: {
            seq: outcome.entry.seq,
            name: outcome.entry.name,
            timeout: outcome.timeoutAt ? outcome.timeoutAt.toISOString() : null,
          },
          ...extras,
        };
        break;
      case 'completed':
        responseBody = {
          done: { result: outcome.output ?? null },
          ...extras,
        };
        break;
      case 'failed':
        responseBody = {
          failed: { error: { message: outcome.error.message, ...(outcome.error.code ? { code: outcome.error.code } : {}) } },
          ...extras,
        };
        break;
      case 'cancelled':
        responseBody = {
          cancelled: { reason: outcome.reason },
          ...extras,
        };
        break;
    }

    if (this.historySink) {
      await this.historySink.record({
        type: 'log.recorded',
        runId: payload.runId,
        workflowName: payload.workflow,
        seq: Number(stepSeqHeader ?? 0),
        message: `http step turn: ${outcome.kind}`,
        traceId: payload.traceId,
        scope: normalizeScope({}),
        at: new Date(payload.now),
      });
    }

    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: responseBody,
    };
  }
}

export function createHttpWorkflowEngine(config: HttpWorkflowConfig, logger: Logger): HttpWorkflowAdapter {
  return new HttpWorkflowAdapter(config, logger);
}
