/**
 * @fileoverview Runs one action between its audit entries. The action is refused unless its
 * `requested` entry is recorded; a failure to record the outcome is logged and never changes the
 * action's result. Each write is bounded by the admin time limit and none is retried.
 * @layer admin
 */
import {
  SubscriptionError,
  encodeAccountKey,
  hashAccountKey,
  withDeadline,
  type Clock,
  type DeadlineWait
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'

import type {
  SubscriptionAdminAudit,
  SubscriptionAdminAuditDetails,
  SubscriptionAdminAuditEvent
} from './admin-audit'
import { storeUnavailable } from './admin-errors'

/** What every entry of one call shares. */
export type AuditedCall = Pick<SubscriptionAdminAuditEvent, 'action' | 'actor' | 'target'>

/** What an action answered, and what it adds to its `succeeded` entry. */
export interface ActionDone<T> {
  readonly value: T
  readonly details: Omit<SubscriptionAdminAuditDetails, 'durationMs' | 'errorCode'>
}

/** What the trail needs around the sink. */
export interface TrailSettings {
  readonly clock: Clock
  readonly timeoutMs: number
  readonly wait: DeadlineWait
  /** The logger of the subscription module. */
  readonly logger: { warn(entry: SubscriptionLogEntry): void }
}

/** Warns that an outcome was not recorded. Nothing the logger raises leaves this function. */
function warnUnrecorded(logger: TrailSettings['logger'], call: AuditedCall): void {
  const { target, action } = call
  const subject = target === null ? '' : ` (account ${hashAccountKey(encodeAccountKey(target))})`
  const message = `The audit sink did not record the outcome of ${action}${subject}.`
  try {
    const written: unknown = logger.warn({
      event: SUBSCRIPTION_LOG_CODES.ADMIN_AUDIT_FAILED,
      message
    })
    void Promise.resolve(written).catch(() => undefined)
  } catch {
    // A logger that throws must not change the result of the action.
  }
}

/** The entries of one audit sink. */
export class AuditTrail {
  constructor(
    private readonly sink: SubscriptionAdminAudit,
    private readonly settings: TrailSettings
  ) {}

  /**
   * Records `requested`, runs the action and records how it ended.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_AUDIT_FAILED` when `requested` was not
   * recorded, with nothing run; otherwise the action's own error, a failure that is not the
   * library's as `SUBSCRIPTION_STORE_UNAVAILABLE`.
   */
  async run<T>(call: AuditedCall, act: () => Promise<ActionDone<T>>): Promise<T> {
    try {
      await this.#record(call, 'requested')
    } catch (cause) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.AUDIT_FAILED, { cause })
    }
    const startedAt = this.settings.clock.now().getTime()
    const elapsed = (): number => Math.max(0, this.settings.clock.now().getTime() - startedAt)
    let done: ActionDone<T>
    try {
      done = await act()
    } catch (error) {
      const failure = error instanceof SubscriptionError ? error : storeUnavailable(error)
      await this.#close(call, 'failed', { durationMs: elapsed(), errorCode: failure.code })
      throw failure
    }
    await this.#close(call, 'succeeded', { durationMs: elapsed(), ...done.details })
    return done.value
  }

  /** Records how an action ended; a failure to is logged. */
  async #close(
    call: AuditedCall,
    outcome: 'succeeded' | 'failed',
    details: SubscriptionAdminAuditDetails
  ): Promise<void> {
    try {
      await this.#record(call, outcome, details)
    } catch {
      warnUnrecorded(this.settings.logger, call)
    }
  }

  /** One write to the sink, under the time limit. */
  async #record(
    call: AuditedCall,
    outcome: SubscriptionAdminAuditEvent['outcome'],
    details?: SubscriptionAdminAuditDetails
  ): Promise<void> {
    const { clock, timeoutMs, wait } = this.settings
    const event: SubscriptionAdminAuditEvent = Object.freeze({
      ...call,
      outcome,
      at: clock.now().toISOString(),
      ...(details === undefined ? {} : { details: Object.freeze(details) })
    })
    const write = Promise.resolve().then(() => this.sink.record(event))
    const written = await withDeadline(write, timeoutMs, wait)
    if (written.timedOut) throw new Error('The audit sink did not answer in time.')
  }
}
