import { z } from 'zod';

/** Neutral wire protocol schemas for driving durable workflows over HTTP (one step per call). */
export const WORKFLOW_STEP_PATH_PREFIX = '/_ensemble/workflows';

export const wireErrorInfoSchema = z.object({
  message: z.string(),
  code: z.string().optional(),
});

export const wireStepEntrySchema = z.object({
  seq: z.number().int().min(0),
  name: z.string().min(1),
  kind: z.enum(['step', 'sleep', 'signal', 'now', 'uuid']),
  attempt: z.number().int().min(1),
  maxAttempts: z.number().int().min(1),
  state: z.enum(['running', 'retrying', 'waiting', 'completed', 'failed']),
  result: z.unknown().optional(),
  error: wireErrorInfoSchema.optional(),
  wakeAt: z.string().datetime({ offset: true }).nullable().optional(),
  startedAt: z.string().datetime({ offset: true }),
  finishedAt: z.string().datetime({ offset: true }).nullable().optional(),
});

export const wireSignalEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  payload: z.unknown(),
  receivedAt: z.string().datetime({ offset: true }),
  consumedAt: z.string().datetime({ offset: true }).nullable().optional(),
  consumedBySeq: z.number().int().min(0).nullable().optional(),
});

export const wireLogEntrySchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().min(0),
  message: z.string(),
  fields: z.record(z.unknown()).optional(),
  recordedAt: z.string().datetime({ offset: true }),
});

export const workflowStepCallRequestSchema = z.object({
  runId: z.string().min(1),
  workflow: z.string().min(1),
  version: z.number().int().min(1),
  input: z.unknown(),
  key: z.string().nullable().optional(),
  traceId: z.string().min(1),
  cancelRequested: z.boolean().optional(),
  cancelReason: z.string().nullable().optional(),
  now: z.string().datetime({ offset: true }),
  steps: z.array(wireStepEntrySchema),
  signals: z.array(wireSignalEntrySchema),
});

export type WorkflowStepCallRequest = z.infer<typeof workflowStepCallRequestSchema>;

const turnExtras = {
  inlineEntries: z.array(wireStepEntrySchema).optional(),
  consumedSignals: z
    .array(
      z.object({
        signalId: z.string().min(1),
        seq: z.number().int().min(0),
        name: z.string().min(1),
      }),
    )
    .optional(),
  logs: z.array(wireLogEntrySchema).optional(),
};

export const workflowStepCallResponseSchema = z.union([
  z
    .object({
      step: z
        .object({
          seq: z.number().int().min(0),
          name: z.string().min(1),
          attempt: z.number().int().min(1),
          maxAttempts: z.number().int().min(1),
          error: wireErrorInfoSchema,
          retryable: z.boolean(),
          nextAttemptAt: z.string().datetime({ offset: true }).nullable().optional(),
        })
        .strict(),
      ...turnExtras,
    })
    .strict(),
  z
    .object({
      step: z
        .object({
          seq: z.number().int().min(0),
          name: z.string().min(1),
          attempt: z.number().int().min(1),
          maxAttempts: z.number().int().min(1),
          result: z.unknown(),
        })
        .strict(),
      ...turnExtras,
    })
    .strict(),
  z
    .object({
      sleep: z
        .object({
          seq: z.number().int().min(0),
          name: z.string().min(1),
          until: z.string().datetime({ offset: true }),
        })
        .strict(),
      ...turnExtras,
    })
    .strict(),
  z
    .object({
      wait: z
        .object({
          seq: z.number().int().min(0),
          name: z.string().min(1),
          timeout: z.string().datetime({ offset: true }).nullable(),
        })
        .strict(),
      ...turnExtras,
    })
    .strict(),
  z
    .object({
      done: z
        .object({
          result: z.unknown(),
        })
        .strict(),
      ...turnExtras,
    })
    .strict(),
  z
    .object({
      failed: z
        .object({
          error: wireErrorInfoSchema,
        })
        .strict(),
      ...turnExtras,
    })
    .strict(),
  z
    .object({
      cancelled: z
        .object({
          reason: z.string().nullable(),
        })
        .strict(),
      ...turnExtras,
    })
    .strict(),
]);

export type WorkflowStepCallResponse = z.infer<typeof workflowStepCallResponseSchema>;
export type WireStepEntry = z.infer<typeof wireStepEntrySchema>;
export type WireSignalEntry = z.infer<typeof wireSignalEntrySchema>;
export type WireLogEntry = z.infer<typeof wireLogEntrySchema>;
