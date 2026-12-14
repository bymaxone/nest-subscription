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
  it('holds nothing before a run ends', () => {
    // Scenario: a process that has reconciled nothing since it started.
    expect(new ReconciliationLog().last()).toBeNull()
  })

  it('holds the latest run only', () => {
    // Scenario: two runs, one after the other.
    const log = new ReconciliationLog()
    log.record(RUN, log.start(), false)
    log.record({ ...RUN, outcome: 'failed', refreshed: 0 }, log.start(), false)
    expect(log.last()).toEqual({ ...RUN, outcome: 'failed', refreshed: 0 })
  })

  it('takes an abandoned run when no later one is on record', () => {
    // Scenario: the run on record is this one, so no run started after it.
    const log = new ReconciliationLog()
    const ticket = log.start()
    log.record(RUN, ticket, false)
    log.record({ ...RUN, refreshed: 0 }, ticket, true)
    expect(log.last()).toMatchObject({ refreshed: 0 })
  })

  it('is not changed by what is done to the object recorded or read', () => {
    // Scenario: the caller keeps and changes both objects.
    const log = new ReconciliationLog()
    const given = { ...RUN }
    log.record(given, log.start(), false)
    given.refreshed = 99
    Object.assign(log.last() as object, { failed: 99 })
    expect(log.last()).toEqual(RUN)
  })
})

describe('the defaults of a run', () => {
  it('are a hundred accounts at ten reads a second', () => {
    // Scenario: what a run uses when the caller passes neither.
    expect([DEFAULT_RECONCILE_BATCH_SIZE, DEFAULT_RECONCILE_CALLS_PER_SECOND]).toEqual([100, 10])
  })
})
