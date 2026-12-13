/**
 * @fileoverview The optional `admin` subpath: the module and the service an application builds its
 * own admin routes on. It brings no controller and no authorization.
 * @layer admin
 */
export { SubscriptionAdminModule } from './admin.module'
export { ADMIN_WAIT, SUBSCRIPTION_ADMIN_OPTIONS } from './admin.options'
export type {
  SubscriptionAdminModuleAsyncOptions,
  SubscriptionAdminModuleOptions,
  SubscriptionAdminModuleScope,
  SubscriptionAdminOptions
} from './admin.options'
export type {
  AccountDetailView,
  AccountListView,
  AccountRowView,
  CountByStatusParams,
  GetAccountParams,
  LastReconciliationView,
  ListAccountsParams,
  SnapshotTrust,
  StatusCountsView,
  SubscriptionAdminConfig
} from './admin.types'
export { SubscriptionAdminService } from './subscription-admin.service'
