import type { Context } from '@mariachi/core';
import { type AuthUser, type AuthUserEvent, type AuthUserStore, type ApplyOutcome, type FirstSight, toChange } from './types';

/** What `ensure` says about a signed-in user. */
export type AuthUserStatus = 'active' | 'banned' | 'deleted';

export interface AuthUsersOptions {
  /** How long event ids are remembered, to drop a redelivery. Default two days (the service retries for one). */
  eventRetentionMs?: number;
  /** How often this process forgets older event ids, at most. Default ten minutes. */
  pruneIntervalMs?: number;
  /** The clock, for tests. */
  now?: () => Date;
}

/**
 * The app's users, kept from what the service says about them: a row the first time a verified
 * token's `sub` is seen, then the service's `user.*` events. Register it with
 * `registerAuthUserProcedures`; the HTTP side calls the procedures.
 */
export class AuthUsers {
  private readonly retentionMs: number;
  private readonly pruneIntervalMs: number;
  private readonly now: () => Date;
  private lastPrune = 0;

  constructor(
    private readonly store: AuthUserStore,
    options: AuthUsersOptions = {},
  ) {
    this.retentionMs = options.eventRetentionMs ?? 2 * 24 * 60 * 60 * 1000;
    this.pruneIntervalMs = options.pruneIntervalMs ?? 10 * 60 * 1000;
    this.now = options.now ?? (() => new Date());
  }

  get(ctx: Context, id: string): Promise<AuthUser | null> {
    return this.store.get(ctx, id);
  }

  /** Makes the user's row on first sight and says whether they may still be let in. */
  async ensure(ctx: Context, first: FirstSight): Promise<AuthUserStatus> {
    const user = await this.store.ensure(ctx, first);
    if (user.deletedAt) return 'deleted';
    if (user.bannedUntil && user.bannedUntil.getTime() > this.now().getTime()) return 'banned';
    return 'active';
  }

  /** Applies one verified event, once per event id. */
  async applyEvent(ctx: Context, eventId: string, event: AuthUserEvent): Promise<ApplyOutcome> {
    const outcome = await this.store.apply(ctx, eventId, toChange(event));
    ctx.logger.info({ eventId, type: event.type, outcome }, 'auth user event');
    await this.pruneNow(ctx);
    return outcome;
  }

  /** Forgets old event ids, at most once per `pruneIntervalMs`. A failure is logged, never thrown: the event is already stored. */
  private async pruneNow(ctx: Context): Promise<void> {
    const now = this.now().getTime();
    if (now - this.lastPrune < this.pruneIntervalMs) return;
    this.lastPrune = now;
    try {
      await this.store.pruneEvents(ctx, new Date(now - this.retentionMs));
    } catch (error) {
      ctx.logger.warn({ error: (error as Error).message }, 'could not forget old auth user event ids');
    }
  }
}
