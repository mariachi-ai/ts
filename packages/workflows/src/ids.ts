import { randomBytes } from 'node:crypto';
import type { WorkflowScope } from './types';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

let lastUlidTime = -1;
const lastUlidRand = new Uint8Array(16);

/** Generates a strictly monotonic Crockford base32 ULID string (26 chars). */
export function ulid(nowMs = Date.now()): string {
  const inputTime = Math.max(0, Math.floor(nowMs));
  let time = inputTime;

  if (time <= lastUlidTime) {
    // Same millisecond (or clock went backwards): keep last timestamp and increment the 80-bit random tail.
    time = lastUlidTime;
    let carry = 1;
    for (let i = 15; i >= 0 && carry > 0; i--) {
      const next = lastUlidRand[i] + carry;
      if (next >= 32) {
        lastUlidRand[i] = 0;
        carry = 1;
      } else {
        lastUlidRand[i] = next;
        carry = 0;
      }
    }
    if (carry > 0) {
      time = lastUlidTime + 1;
      lastUlidTime = time;
    }
  } else {
    lastUlidTime = time;
    const rand = randomBytes(10);
    let acc = 0;
    let bits = 0;
    let outIdx = 0;
    for (const byte of rand) {
      acc = (acc << 8) | byte;
      bits += 8;
      while (bits >= 5 && outIdx < 16) {
        bits -= 5;
        lastUlidRand[outIdx++] = (acc >>> bits) & 31;
      }
    }
    while (outIdx < 16) lastUlidRand[outIdx++] = 0;
  }

  let timePart = '';
  let t = time;
  for (let i = 0; i < 10; i++) {
    timePart = CROCKFORD[t % 32] + timePart;
    t = Math.floor(t / 32);
  }
  let randPart = '';
  for (let i = 0; i < 16; i++) {
    randPart += CROCKFORD[lastUlidRand[i]];
  }
  return `${timePart}${randPart}`;
}

export function newWorkflowRunId(nowMs = Date.now()): string {
  return `wfr_${ulid(nowMs)}`;
}

export function newRecordId(prefix: string, nowMs = Date.now()): string {
  return `${prefix}_${ulid(nowMs)}`;
}

/** Normalizes a scope object so empty/undefined fields become null consistently. */
export function normalizeScope(scope?: WorkflowScope): Required<WorkflowScope> {
  return {
    tenantId: scope?.tenantId ?? null,
    workspaceId: scope?.workspaceId ?? null,
    projectId: scope?.projectId ?? null,
    environment: scope?.environment ?? null,
    machineId: scope?.machineId ?? null,
  };
}

/** Stable string key representing the exact scope tuple for key & idempotency uniqueness. */
export function scopeKey(scope?: WorkflowScope): string {
  const s = normalizeScope(scope);
  return [s.tenantId ?? '-', s.workspaceId ?? '-', s.projectId ?? '-', s.environment ?? '-', s.machineId ?? '-'].join('|');
}

/** True when `runScope` matches every defined (non-undefined) field of `filterScope`. */
export function matchesScope(runScope: WorkflowScope, filterScope?: WorkflowScope): boolean {
  if (!filterScope) return true;
  const r = normalizeScope(runScope);
  if (filterScope.tenantId !== undefined && r.tenantId !== (filterScope.tenantId ?? null)) return false;
  if (filterScope.workspaceId !== undefined && r.workspaceId !== (filterScope.workspaceId ?? null)) return false;
  if (filterScope.projectId !== undefined && r.projectId !== (filterScope.projectId ?? null)) return false;
  if (filterScope.environment !== undefined && r.environment !== (filterScope.environment ?? null)) return false;
  if (filterScope.machineId !== undefined && r.machineId !== (filterScope.machineId ?? null)) return false;
  return true;
}
