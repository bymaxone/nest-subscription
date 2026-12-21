/**
 * @fileoverview Pins the public surface of the `admin` subpath.
 * @layer admin
 */
import { ADMIN_ACTIONS, SUBSCRIPTION_ADMIN_AUDIT } from './admin-audit'
import { SubscriptionAdminModule } from './admin.module'
import { ADMIN_WAIT, SUBSCRIPTION_ADMIN_OPTIONS } from './admin.options'
import * as entry from './index'
import { SubscriptionAdminActionsService } from './subscription-admin-actions.service'
import { SubscriptionAdminService } from './subscription-admin.service'

describe('admin entry point', () => {
  it('exports the module, the two services, the action list and the three tokens', () => {
    // Scenario: the entry point is loaded by its relative path.
    expect({ ...entry }).toStrictEqual({
      ADMIN_ACTIONS,
      ADMIN_WAIT,
      SUBSCRIPTION_ADMIN_AUDIT,
      SUBSCRIPTION_ADMIN_OPTIONS,
      SubscriptionAdminActionsService,
      SubscriptionAdminModule,
      SubscriptionAdminService
    })
  })

  it('lists exactly the three audited actions, frozen', () => {
    // Scenario: the list is what the audit, the services and the gate agree on.
    expect(entry.ADMIN_ACTIONS).toStrictEqual([
      'subscription.account.refresh',
      'subscription.reconciliation.run',
      'subscription.deliveries.purge'
    ])
    expect(Object.isFrozen(entry.ADMIN_ACTIONS)).toBe(true)
  })
})
