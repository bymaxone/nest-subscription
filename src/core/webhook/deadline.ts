/**
 * @fileoverview The token of the wait the receiver races its work against. The race and the default
 * wait are in the internal bundle, shared with the admin reads, and are re-exported here.
 * @layer core
 */

export { timerWait, withDeadline } from '@bymax-one/nest-subscription/internal'
export type { DeadlineResult, DeadlineWait } from '@bymax-one/nest-subscription/internal'

/**
 * Injection token of the wait the receiver races its work against. The module provides the timer
 * wait; a test provides a wait it resolves by hand.
 */
export const WEBHOOK_WAIT = Symbol('WEBHOOK_WAIT')
