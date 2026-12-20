/**
 * @fileoverview The stages of one refresh flight, told to every caller that got the flight.
 * @layer core
 */
import type { SubscriptionChange } from '@bymax-one/nest-subscription/shared'

/**
 * What a flight has done so far. Each stage is a promise that settles once, when the flight
 * reaches it, and never settles for a flight that ends before it: a caller attaches to the
 * flight it was given, so no caller is told of a stage another flight reached.
 */
export class FlightStages {
  /** Settles when the source answered the read. */
  readonly read: Promise<void>
  /** Settles with the changes the store wrote with the snapshot, before the cache is dropped. */
  readonly stored: Promise<readonly SubscriptionChange[]>
  /** Marks the read as answered. */
  reached!: () => void
  /** Marks the snapshot as stored with `changes`. */
  kept!: (changes: readonly SubscriptionChange[]) => void

  constructor() {
    this.read = new Promise<void>((resolve) => (this.reached = resolve))
    this.stored = new Promise((resolve) => (this.kept = resolve))
  }
}

/** What a caller is told of the flight it got, each notice at most once. */
export interface FlightProgress {
  /** The source answered the read. */
  readonly sourceRead: () => void
  /** The store wrote the snapshot, with these changes. */
  readonly stored: (changes: readonly SubscriptionChange[]) => void
}
