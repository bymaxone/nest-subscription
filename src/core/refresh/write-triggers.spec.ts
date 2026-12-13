/**
 * @fileoverview Pins what each production path tells the store caused its write: a refresh asked
 * for, a background refresh after a stale read, a webhook, a reconciliation run and a management
 * operation each record their own trigger, with the summary of the snapshot written.
 * @layer core
 */
import {
  ACCOUNT,
  harness,
  snapshotOf,
  subscriptionOf,
  type Harness
} from '../management/management.builders.spec'
import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { timerWait } from '../webhook/deadline'
import { WebhookProcessor } from '../webhook/webhook.processor'
import { SnapshotRefresher } from './snapshot-refresher'

/** Longer than the default maximum age of a snapshot. */
const LONG_AFTER_MS = 48 * 60 * 60 * 1000

/** The trigger and the status the store lists for the one account. */
async function recorded(parts: Harness): Promise<readonly [string | null, string]> {
  const [row] = (await parts.store.listAccounts({ limit: 10, cursor: null })).rows
  if (row === undefined) throw new Error('nothing was written')
  return [row.trigger, row.summary.status]
}

/** A harness whose source holds an active subscription of the account. */
function subscribed(): Harness {
  const parts = harness()
  parts.source.setAccount(ACCOUNT, snapshotOf(ACCOUNT, [subscriptionOf()]))
  return parts
}

/** Lets every promise already queued settle. */
async function settle(): Promise<void> {
  for (const _turn of Array.from({ length: 50 })) await Promise.resolve()
}

describe('the trigger a write records', () => {
  it('is request for a refresh the host asked for', async () => {
    // Scenario: the host calls `refresh`.
    const parts = subscribed()
    await parts.service.refresh(ACCOUNT)
    expect(await recorded(parts)).toEqual(['request', 'active'])
  })

  it('is background for the refresh a stale read starts', async () => {
    // Scenario: the stored snapshot is past the maximum age when it is read.
    const parts = subscribed()
    await parts.service.refresh(ACCOUNT)
    parts.clock.advance(LONG_AFTER_MS)
    await parts.service.getSnapshot(ACCOUNT)
    await settle()
    expect((await recorded(parts))[0]).toBe('background')
  })

  it('is reconciliation for a run of the reconciler', async () => {
    // Scenario: the stored account is due and a run refreshes it.
    const parts = subscribed()
    await parts.service.refresh(ACCOUNT)
    parts.clock.advance(LONG_AFTER_MS)
    await parts.service.reconcile()
    expect((await recorded(parts))[0]).toBe('reconciliation')
  })

  it('is webhook for a notification that names the account', async () => {
    // Scenario: a verified event arrives for an account nothing was stored for.
    const { source, store, clock } = subscribed()
    const options = resolveOptions({ source, store, clock, accountResolver: () => null })
    const bridge = new ObserverBridge(null, clock)
    const refresher = new SnapshotRefresher(source, store, clock, null, null, bridge)
    const processor = new WebhookProcessor(
      source,
      store,
      clock,
      options,
      refresher,
      bridge,
      timerWait
    )
    await processor.process(
      source.buildRequest({
        eventId: 'evt-1',
        accountIds: [ACCOUNT.accountId],
        kind: 'renewal',
        eventTime: clock.now().toISOString(),
        environment: 'production'
      })
    )
    const [row] = (await store.listAccounts({ limit: 10, cursor: null })).rows
    expect(row?.trigger).toBe('webhook')
  })

  it('is management for the read back after an operation', async () => {
    // Scenario: the source takes a renewal stop and the next read shows it.
    const parts = subscribed()
    await parts.service.refresh(ACCOUNT)
    const after = snapshotOf(ACCOUNT, [subscriptionOf({ willRenew: 'no' })])
    parts.source.setOperationResult('stop_renewal', 'play_store', { outcome: 'accepted' }, () =>
      parts.source.setAccount(ACCOUNT, after)
    )
    parts.source.setCapabilities('play_store', {
      operations: ['stop_renewal'],
      managementReference: null
    })
    await parts.service.stopRenewal(ACCOUNT, 'sub-1')
    expect(await recorded(parts)).toEqual(['management', 'will_not_renew'])
  })
})
