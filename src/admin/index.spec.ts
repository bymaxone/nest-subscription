/**
 * @fileoverview Pins the public surface of the `admin` subpath.
 * @layer admin
 */
import { SubscriptionAdminModule } from './admin.module'
import { ADMIN_WAIT, SUBSCRIPTION_ADMIN_OPTIONS } from './admin.options'
import * as entry from './index'
import { SubscriptionAdminService } from './subscription-admin.service'

describe('admin entry point', () => {
  it('exports the module, the service and the two tokens', () => {
    // Scenario: the entry point is loaded by its relative path.
    expect({ ...entry }).toStrictEqual({
      ADMIN_WAIT,
      SUBSCRIPTION_ADMIN_OPTIONS,
      SubscriptionAdminModule,
      SubscriptionAdminService
    })
  })
})
