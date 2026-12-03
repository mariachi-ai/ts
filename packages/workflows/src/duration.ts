import { WorkflowsError } from '@mariachi/core';
import type { DurationInput, WorkflowBackoffKind, WorkflowRetryConfig } from './types';

const DURATION_RE = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/;

const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Parses a duration string ("500ms", "30s", "20m", "2h", "3d") or non-negative ms number into integer ms. */
export function parseDurationMs(input: DurationInput): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) {
      throw new WorkflowsError('workflows/invalid-duration', `Duration must be a finite non-negative number, got ${input}`);
    }
    return Math.round(input);
  }
  const m = DURATION_RE.exec(input.trim());
  if (!m) {
    throw new WorkflowsError('workflows/invalid-duration', `Invalid duration "${input}". Use ms, s, m, h, or d (e.g. "30s", "20m", "3d").`);
  }
  const value = Number(m[1]);
  const unit = m[2];
  return Math.round(value * UNIT_MS[unit]);
}

/** Resolves a `sleep` target (duration or Date) to an absolute wake timestamp. */
export function resolveWakeAt(durationOrUntil: DurationInput | Date, now: Date): Date {
  if (durationOrUntil instanceof Date) {
    if (Number.isNaN(durationOrUntil.getTime())) {
      throw new WorkflowsError('workflows/invalid-duration', 'Sleep target Date is invalid');
    }
    return new Date(durationOrUntil.getTime());
  }
  return new Date(now.getTime() + parseDurationMs(durationOrUntil));
}

/** Computes retry delay in ms for 1-based failed attempt number (`attempt = 1` is after the first failure). */
export function computeRetryDelayMs(attempt: number, config?: Partial<WorkflowRetryConfig>): number {
  const backoff: WorkflowBackoffKind = config?.backoff ?? 'exponential';
  const baseMs = config?.delay !== undefined ? parseDurationMs(config.delay) : 1_000;
  const maxMs = config?.maxDelay !== undefined ? parseDurationMs(config.maxDelay) : 60_000;
  let delay: number;
  if (backoff === 'fixed') {
    delay = baseMs;
  } else if (backoff === 'linear') {
    delay = baseMs * Math.max(1, attempt);
  } else {
    delay = baseMs * 2 ** Math.max(0, attempt - 1);
  }
  return Math.min(delay, maxMs);
}
