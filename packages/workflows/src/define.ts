import type { z } from 'zod';
import { WorkflowsError } from '@mariachi/core';
import type { WorkflowContext, WorkflowDefinition, WorkflowRetryConfig } from './types';

const WORKFLOW_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

export interface DefineWorkflowConfig<TInput, TOutput> {
  name: string;
  /** Definition version (integer >= 1). Defaults to 1. */
  version?: number;
  /** Input schema validated when starting a run. */
  input: z.ZodType<TInput, z.ZodTypeDef, unknown>;
  /** Default step retry policy for steps that don't specify their own. */
  defaultStepRetry?: WorkflowRetryConfig;
  /** Deterministic workflow orchestration function. */
  run: (ctx: WorkflowContext, input: TInput) => Promise<TOutput>;
}

/** Declares a versioned, typed durable workflow definition. */
export function defineWorkflow<TInput, TOutput>(
  config: DefineWorkflowConfig<TInput, TOutput>,
): WorkflowDefinition<TInput, TOutput> {
  if (!WORKFLOW_NAME_RE.test(config.name)) {
    throw new WorkflowsError(
      'workflows/invalid-name',
      `Workflow name "${config.name}" must start with an alphanumeric character and contain only letters, digits, ".", "_", ":", or "-" (max 100 chars).`,
    );
  }
  const version = config.version ?? 1;
  if (!Number.isInteger(version) || version < 1) {
    throw new WorkflowsError('workflows/invalid-version', `Workflow "${config.name}" version must be a positive integer, got ${version}`);
  }
  return {
    name: config.name,
    version,
    input: config.input,
    defaultStepRetry: config.defaultStepRetry,
    run: config.run,
  };
}
