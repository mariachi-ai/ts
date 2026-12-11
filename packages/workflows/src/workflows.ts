import {
  resolveInstrumentation,
  withSpan,
  type Context,
  type Disposable,
  type Instrumentable,
  type InstrumentationDeps,
  type Logger,
  type MetricsAdapter,
  type TracerAdapter,
} from '@mariachi/core';
import type {
  WorkflowBackend,
  WorkflowDefinition,
  WorkflowHistorySink,
  WorkflowListFilter,
  WorkflowRunRecord,
  WorkflowScope,
  WorkflowStartOptions,
  WorkflowStartResult,
} from './types';

/**
 * Workflows service: wraps any `WorkflowBackend` (memory, Postgres, Restate, HTTP) with
 * Mariachi context propagation, OpenTelemetry spans, and metrics.
 */
export abstract class Workflows implements Instrumentable, Disposable {
  readonly logger: Logger;
  readonly tracer?: TracerAdapter;
  readonly metrics?: MetricsAdapter;
  protected readonly backend: WorkflowBackend;

  constructor(config: { backend: WorkflowBackend }, instrumentation?: InstrumentationDeps) {
    const resolved = resolveInstrumentation(instrumentation);
    this.logger = resolved.logger;
    this.tracer = resolved.tracer;
    this.metrics = resolved.metrics;
    this.backend = config.backend;
  }

  registerWorkflow<TInput, TOutput>(definition: WorkflowDefinition<TInput, TOutput>): void {
    this.backend.registerWorkflow(definition);
  }

  setHistorySink(sink: WorkflowHistorySink | undefined): void {
    this.backend.setHistorySink?.(sink);
  }

  async start<TInput, TOutput>(
    ctx: Context,
    workflow: WorkflowDefinition<TInput, TOutput> | string,
    input: TInput,
    options: WorkflowStartOptions = {},
  ): Promise<string> {
    const res = await this.startWithResult(ctx, workflow, input, options);
    return res.runId;
  }

  async startWithResult<TInput, TOutput>(
    ctx: Context,
    workflow: WorkflowDefinition<TInput, TOutput> | string,
    input: TInput,
    options: WorkflowStartOptions = {},
  ): Promise<WorkflowStartResult> {
    const workflowName = typeof workflow === 'string' ? workflow : workflow.name;
    return withSpan(this.tracer, 'workflows.start', { workflow: workflowName }, async () => {
      const scope: WorkflowScope = {
        tenantId: ctx.tenantId ?? undefined,
        ...options.scope,
      };
      const result = await this.backend.start(workflow, input, {
        ...options,
        scope,
        traceId: options.traceId ?? ctx.traceId,
      });
      this.metrics?.increment('workflows.started', 1, { workflow: workflowName, deduped: String(result.deduped) });
      ctx.logger.debug({ workflow: workflowName, runId: result.runId, deduped: result.deduped }, 'workflow started');
      return result;
    });
  }

  async signal(ctx: Context, runId: string, name: string, payload?: unknown, scope?: WorkflowScope): Promise<void> {
    return withSpan(this.tracer, 'workflows.signal', { runId, signal: name }, async () => {
      await this.backend.signal(runId, name, payload, scope ?? (ctx.tenantId ? { tenantId: ctx.tenantId } : undefined));
      this.metrics?.increment('workflows.signalled', 1, { signal: name });
    });
  }

  async cancel(ctx: Context, runId: string, reason?: string, scope?: WorkflowScope): Promise<boolean> {
    return withSpan(this.tracer, 'workflows.cancel', { runId }, async () => {
      const ok = await this.backend.cancel(runId, reason, scope ?? (ctx.tenantId ? { tenantId: ctx.tenantId } : undefined));
      if (ok) this.metrics?.increment('workflows.cancelled', 1);
      return ok;
    });
  }

  get(ctx: Context, runId: string, scope?: WorkflowScope): Promise<WorkflowRunRecord | null> {
    return this.backend.get(runId, scope ?? (ctx.tenantId ? { tenantId: ctx.tenantId } : undefined));
  }

  list(ctx: Context, filter: WorkflowListFilter = {}): Promise<WorkflowRunRecord[]> {
    const scope = filter.scope ?? (ctx.tenantId ? { tenantId: ctx.tenantId } : undefined);
    return this.backend.list({ ...filter, scope });
  }

  async startWorker(): Promise<void> {
    await this.backend.startWorker();
  }

  async stopWorker(): Promise<void> {
    await this.backend.stopWorker();
  }

  async connect(): Promise<void> {
    await this.backend.connect();
  }

  async disconnect(): Promise<void> {
    await this.backend.disconnect();
  }

  isHealthy(): Promise<boolean> {
    return this.backend.isHealthy();
  }
}

export class DefaultWorkflows extends Workflows {}
