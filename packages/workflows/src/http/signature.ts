import { createHmac, timingSafeEqual } from 'node:crypto';
import { WorkflowsError } from '@mariachi/core';

/** Maximum clock skew tolerated on incoming step signatures, in seconds. */
export const WORKFLOW_SIGNATURE_TOLERANCE_SECONDS = 300;

export const WORKFLOW_HTTP_HEADERS = {
  runId: 'Workflows-Run-Id',
  stepSeq: 'Workflows-Step-Seq',
  attempt: 'Workflows-Attempt',
  signature: 'Workflows-Signature',
} as const;

const HEADER_RE = /^t=([0-9]{1,12})((?:,v1=[0-9a-f]{64}){1,2})$/;
const RUN_ID_RE = /^(?:wfr|run)_[0-9A-HJKMNP-TV-Z]{26}$/;
const STEP_SEQ_RE = /^(?:0|[1-9][0-9]{0,2})$/;
const ATTEMPT_RE = /^[1-9][0-9]{0,2}$/;

export interface SignedWorkflowCall {
  runId: string;
  stepSeq: string;
  attempt: string;
}

function isWellFormed(call: Partial<SignedWorkflowCall> | undefined): call is SignedWorkflowCall {
  return (
    typeof call?.runId === 'string' &&
    RUN_ID_RE.test(call.runId) &&
    typeof call?.stepSeq === 'string' &&
    STEP_SEQ_RE.test(call.stepSeq) &&
    typeof call?.attempt === 'string' &&
    ATTEMPT_RE.test(call.attempt)
  );
}

function hmacHex(secret: string, t: number, call: SignedWorkflowCall, body: string | Uint8Array): string {
  return createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(`${t}.${call.runId}.${call.stepSeq}.${call.attempt}.`)
    .update(body)
    .digest('hex');
}

/**
 * Produces `Workflows-Signature`: `t=<unix_seconds>,v1=<hex>[,v1=<hex>]` over
 * `<t>.<runId>.<stepSeq>.<attempt>.<rawBody>`, supporting 1 or 2 secrets during rotation.
 */
export function signWorkflowStep(
  secrets: readonly string[],
  call: SignedWorkflowCall,
  body: string | Uint8Array,
  t: number,
): string {
  if (secrets.length < 1 || secrets.length > 2) {
    throw new WorkflowsError('workflows/invalid-signature-input', 'Sign with one secret, or two during a rotation');
  }
  if (!Number.isInteger(t) || t < 0) {
    throw new WorkflowsError('workflows/invalid-signature-input', 'Signature timestamp t must be whole Unix seconds');
  }
  if (!isWellFormed(call)) {
    throw new WorkflowsError(
      'workflows/invalid-signature-input',
      'Invalid signed call headers: runId must be wfr_/run_ + ULID, stepSeq 0..999, attempt 1..999',
    );
  }
  return `t=${t}${secrets.map((s) => `,v1=${hmacHex(s, t, call, body)}`).join('')}`;
}

/**
 * Verifies `Workflows-Signature` in constant time against one or two active secrets.
 * Header formats are validated before computing the HMAC so no field can inject `.` separators.
 */
export function verifyWorkflowStepSignature(
  secrets: string | readonly string[],
  header: string | null | undefined,
  call: Partial<SignedWorkflowCall> | undefined,
  rawBody: string | Uint8Array,
  nowSeconds: number,
): boolean {
  const m = header ? HEADER_RE.exec(header) : null;
  const secretList = (typeof secrets === 'string' ? [secrets] : secrets).filter(Boolean);
  if (!m || secretList.length === 0 || !isWellFormed(call)) return false;

  const t = Number(m[1]);
  if (Math.abs(nowSeconds - t) > WORKFLOW_SIGNATURE_TOLERANCE_SECONDS) return false;

  const receivedSigs = (m[2] ?? '').split(',v1=').slice(1);
  for (const secret of secretList) {
    const expected = Buffer.from(hmacHex(secret, t, call, rawBody), 'hex');
    for (const hex of receivedSigs) {
      const got = Buffer.from(hex, 'hex');
      if (got.length === expected.length && timingSafeEqual(got, expected)) {
        return true;
      }
    }
  }
  return false;
}
