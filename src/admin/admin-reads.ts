/**
 * @fileoverview The only place where the admin reads reach the store and the billing source. It
 * calls what reads and nothing else; `check:admin-readonly` refuses any other use of either port,
 * here and in the rest of the subpath.
 * @layer admin
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  SUBSCRIPTION_SOURCE,
  SUBSCRIPTION_STORE,
  storeCapabilities,
  type AccountListQuery,
  type AccountPage,
  type SourceDescription,
  type StoreCapabilities,
  type StoredSnapshot,
  type SubscriptionSource,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'

/** What the source adapter says about itself. */
export interface SourceFacts {
  /** The adapter's name. */
  readonly name: string
  /** Whether it admits sandbox purchases, as it states it. */
  readonly admitsSandbox: unknown
  /** Its description, when it has one. */
  readonly description: SourceDescription | undefined
}

/** One page of the listing, as the store answers it. */
export type AccountLister = (query: AccountListQuery) => Promise<AccountPage>

/** The status count, as the store answers it. */
export type AccountCounter = (tenantId?: string) => Promise<unknown>

/** The reads of the store and of the source. */
@Injectable()
export class AdminReads {
  constructor(
    @Inject(SUBSCRIPTION_STORE) private readonly store: SubscriptionStore,
    @Inject(SUBSCRIPTION_SOURCE) private readonly source: SubscriptionSource
  ) {}

  /** The listing of the store, or `null` when it cannot list. */
  lister(): AccountLister | null {
    if (typeof this.store.listAccounts !== 'function') return null
    return this.store.listAccounts.bind(this.store)
  }

  /** The status count of the store, or `null` when it cannot count. */
  counter(): AccountCounter | null {
    if (typeof this.store.countAccountsByStatus !== 'function') return null
    return this.store.countAccountsByStatus.bind(this.store)
  }

  /** The stored state of one account. */
  getSnapshot(key: string): Promise<StoredSnapshot | null> {
    return this.store.getSnapshot(key)
  }

  /** The abilities of the store. */
  abilities(): StoreCapabilities {
    return storeCapabilities(this.store)
  }

  /** The adapter's name. */
  get sourceName(): string {
    return this.source.name
  }

  /** What the adapter says about itself. */
  describeSource(): SourceFacts {
    return {
      name: this.source.name,
      admitsSandbox: this.source.admitsSandbox,
      description: this.source.describe?.()
    }
  }
}
