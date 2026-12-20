/**
 * @fileoverview The part of the subscription module's resolved options the admin reads use,
 * declared here because this subpath imports nothing from the core one. A type test pins that the
 * resolved options satisfy it.
 * @layer admin
 */
import type {
  Secret,
  WebhookDeliveryPage,
  WebhookDeliveryQuery
} from '@bymax-one/nest-subscription/internal'
import type { SubscriptionLogEntry } from '@bymax-one/nest-subscription/shared'

/** What the admin reads of the host's configuration. */
export interface AdminHostOptions {
  /** What the guard does when it cannot show a snapshot current. */
  readonly failPolicy: 'refuse' | 'last_known_state'
  /** The tolerance of `last_known_state`, in milliseconds. */
  readonly lastKnownStateToleranceMs: number
  /** The age after which a snapshot is refreshed on its next read, in milliseconds. */
  readonly maxSnapshotAgeMs: number
  /** The lifetime of an entry of the snapshot cache, in milliseconds. */
  readonly cacheTtlMs: number
  /** Whether sandbox purchases grant access. */
  readonly allowSandbox: boolean
  /** Whether sandbox access in production is confirmed. */
  readonly confirmSandboxInProduction: boolean
  /** Whether this is a production environment. */
  readonly isProduction: boolean
  /** Whether the host serves several tenants. */
  readonly multiTenant: boolean
  /** The cache, or `null` when the host set none. */
  readonly cache: object | null
  /** The change hook, or `null` when the host set none. */
  readonly onChange: unknown
  /** Whether the webhook controller is mounted. */
  readonly webhookController: boolean
  /** The route of the webhook controller, or `null` when the host set none. */
  readonly webhookPath: string | null
  /** How long the receiver works on one notification before answering, in milliseconds. */
  readonly webhookDeadlineMs: number
  /** How long processed event identifiers are kept, in milliseconds. */
  readonly eventRetentionMs: number
  /** The host's delivery log, of which the admin reads only `list`, or `null` when it set none. */
  readonly deliveryLog: {
    list(query: WebhookDeliveryQuery): Promise<WebhookDeliveryPage>
  } | null
  /** How long deliveries are kept, in milliseconds. */
  readonly deliveryRetentionMs: number
  /** Whether refused deliveries are recorded. */
  readonly recordRefusedDeliveries: boolean
  /** The salt of the account hashes, or `null` when the host set none. */
  readonly accountHashSalt: Secret | null
  /** Where the library writes its warnings. */
  readonly logger: { warn(entry: SubscriptionLogEntry): void }
}
