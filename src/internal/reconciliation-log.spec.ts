/**
 * @fileoverview Pins the record of the last reconciliation run: empty until a run ends, replaced by
 * each run, and copied in and out so no holder can change it.
 * @layer internal
 */
import {
  DEFAULT_RECONCILE_BATCH_SIZE,
  DEFAULT_RECONCILE_CALLS_PER_SECOND,
  ReconciliationLog,
  type ReconciliationRun
} from './reconciliation-log'

const RUN: ReconciliationRun = {
  outcome: 'completed',
  refreshed: 2,
  failed: 1,
  durationMs: 30,
  endedAt: '2026-01-01T00:00:00.030Z'
}

describe('ReconciliationLog', () => {
  // Scenario: a process that has reconciled nothing since it started.
  it('holds nothing before a run ends', () => {
    expect(new ReconciliationLog().last()).toBeNull()
  })

  // Scenario: two runs, one after the other.
  it('holds the latest run only', () => {
    const log = new ReconciliationLog()
    log.record(RUN, log.start(), false)
    log.record({ ...RUN, outcome: 'failed', refreshed: 0 }, log.start(), false)
    expect(log.last()).toEqual({ ...RUN, outcome: 'failed', refreshed: 0 })
  })

  // Scenario: the run on record is this one, so no run started after it.
  it('takes an abandoned run when no later one is on record', () => {
    const log = new ReconciliationLog()
    const ticket = log.start()
    log.record(RUN, ticket, false)
    log.record({ ...RUN, refreshed: 0 }, ticket, true)
    expect(log.last()).toMatchObject({ refreshed: 0 })
  })

  // Scenario: the caller keeps and changes both objects.
  it('is not changed by what is done to the object recorded or read', () => {
    const log = new ReconciliationLog()
    const given = { ...RUN }
    log.record(given, log.start(), false)
    given.refreshed = 99
    Object.assign(log.last() as object, { failed: 99 })
    expect(log.last()).toEqual(RUN)
  })
})

describe('the defaults of a run', () => {
  // Scenario: what a run uses when the caller passes neither.
  it('are a hundred accounts at six reads a second', () => {
    expect([DEFAULT_RECONCILE_BATCH_SIZE, DEFAULT_RECONCILE_CALLS_PER_SECOND]).toEqual([100, 6])
  })
})
