/**
 * @fileoverview `revenueCatSource`: the factory that returns RevenueCat as a billing source. The
 * adapter reads a customer from version 2 of the REST API, verifies webhooks by the header and by
 * the signature, filters sandbox purchases itself, and turns an event into the accounts to read.
 * Everything it holds, credentials and webhook secrets included, is in `#private` fields, so no
 * serialization, spread or inspection of the adapter reaches a secret (SEC05).
 * @layer revenuecat
 */
import type {
  AccountReference,
  ManagedRecord,
  ExtendRequest,
  OperationResult,
  PurchaseStart,
  SourceCapabilities,
  SourceDescription,
  SubscriptionSource,
  WebhookRequest,
  WebhookVerification,
  Secret
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_LOG_CODES,
  type OneTimePurchaseRecord,
  type SubscriptionEnvironment,
  type SubscriptionRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import { capabilitiesOf } from './management/capabilities'
import { extendAt } from './management/extend'
import type { RevenueCatManagementContext } from './management/management-context'
import { refundAt } from './management/refund'
import { stopRenewalAt } from './management/stop-renewal'
import { readRevenueCatAccount } from './read/read-account'
import type { RevenueCatReadContext } from './read/read-context'
import { readOneTimePurchases } from './read/read-one-time-purchases'
import { RevenueCatHttp } from './revenuecat-http'
import {
  resolveRevenueCatOptions,
  type ResolvedRevenueCatOptions,
  type RevenueCatSourceOptions
} from './revenuecat.options'
import { startWebPurchase } from './start/start-purchase'
import { parseEvent } from './webhook/parse-event'
import { REFUSED, isAuthentic, reportWeakMethod } from './webhook/verify-webhook'
import { writeWarning } from './write-warning'

/** The name stored on every snapshot this source makes. */
export const REVENUECAT_SOURCE_NAME = 'revenuecat'

/** The line written for an event that names no account the host can have. */
export const UNIDENTIFIED_EVENT_LINE =
  'A RevenueCat event named only anonymous identifiers, so no account was refreshed.'

/** The adapter. It is built by {@link revenueCatSource}. */
class RevenueCatSource implements SubscriptionSource {
  readonly name = REVENUECAT_SOURCE_NAME
  readonly admitsSandbox: boolean
  readonly #options: ResolvedRevenueCatOptions
  readonly #context: RevenueCatReadContext
  readonly #management: RevenueCatManagementContext

  constructor(options: ResolvedRevenueCatOptions) {
    this.#options = options
    this.admitsSandbox = options.allowSandbox
    const rateLimit = {
      attempts: options.rateLimitAttempts,
      maxWaitMs: options.rateLimitMaxWaitMs,
      wait: options.wait,
      clock: options.clock,
      logger: options.logger
    }
    const http = new RevenueCatHttp({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      timeoutMs: options.requestTimeoutMs,
      fetch: options.fetch,
      rateLimit
    })
    this.#management = {
      http,
      httpV1:
        options.apiKeyV1 === null
          ? null
          : new RevenueCatHttp({
              baseUrl: options.baseUrlV1,
              apiKey: options.apiKeyV1,
              timeoutMs: options.requestTimeoutMs,
              fetch: options.fetch,
              rateLimit
            }),
      projectId: options.projectId
    }
    this.#context = {
      http,
      projectId: options.projectId,
      sourceName: REVENUECAT_SOURCE_NAME,
      allowSandbox: options.allowSandbox,
      clock: options.clock
    }
  }

  readAccount(account: AccountReference): Promise<SubscriptionSnapshot> {
    return readRevenueCatAccount(this.#context, account)
  }

  readPurchases(account: AccountReference): Promise<readonly OneTimePurchaseRecord[]> {
    return readOneTimePurchases(this.#context, account)
  }

  /**
   * The start of a web purchase from the host's Web Purchase Link. The request's `returnUrl` is not
   * used: RevenueCat takes no per-request return address, the page it sends the person to after
   * paying is set in the link's own configuration.
   */
  startPurchase(account: AccountReference, productReference: string): Promise<PurchaseStart> {
    return Promise.resolve(
      startWebPurchase(this.#options.webPurchaseLinkBase, account, productReference)
    )
  }

  verifyWebhook(request: WebhookRequest): Promise<WebhookVerification> {
    if (!isAuthentic(this.#options, request)) return Promise.resolve(REFUSED)
    const { notification, unidentified } = parseEvent(request.rawBody, this.#options.clock.now())
    if (unidentified) this.#reportUnidentified(notification.kind, notification.environment)
    return Promise.resolve({ accepted: true, notification })
  }

  describe(): SourceDescription {
    const { webhookAuthorization, webhookSigningSecret } = this.#options
    const hasPrevious = (secret: Secret | null): boolean => (secret?.candidates().length ?? 0) > 1
    return {
      webhookVerification: {
        isSignatureChecked: webhookSigningSecret !== null,
        isAuthorizationHeaderChecked: webhookAuthorization !== null,
        hasPreviousSigningSecret: hasPrevious(webhookSigningSecret),
        hasPreviousAuthorization: hasPrevious(webhookAuthorization),
        signatureToleranceMs:
          webhookSigningSecret === null ? null : this.#options.signatureToleranceMs
      },
      requestTimeoutMs: this.#options.requestTimeoutMs
    }
  }

  capabilities(_account: AccountReference, target: ManagedRecord): Promise<SourceCapabilities> {
    return capabilitiesOf(this.#management, target)
  }

  stopRenewal(
    account: AccountReference,
    subscription: SubscriptionRecord
  ): Promise<OperationResult> {
    return stopRenewalAt(this.#management, account, subscription)
  }

  extend(
    _account: AccountReference,
    subscription: SubscriptionRecord,
    extension: ExtendRequest
  ): Promise<OperationResult> {
    return extendAt(this.#management, subscription, extension)
  }

  refund(account: AccountReference, target: ManagedRecord): Promise<OperationResult> {
    return refundAt(this.#management, account, target)
  }

  /** Records an event that named no account, with no identifier, and never fails the request. */
  #reportUnidentified(kind: string, environment: SubscriptionEnvironment): void {
    writeWarning(this.#options.logger, {
      event: SUBSCRIPTION_LOG_CODES.EVENT_UNIDENTIFIED,
      message: UNIDENTIFIED_EVENT_LINE
    })
    try {
      // `Promise.resolve` adopts a returned promise or thenable, so its rejection is handled here.
      void Promise.resolve(this.#options.onUnidentifiedEvent?.({ kind, environment })).catch(
        () => undefined
      )
    } catch {
      // A callback that fails must not fail the verification.
    }
  }
}

/**
 * Creates the RevenueCat source. The options are validated before anything else happens; when only
 * the static authorization header is configured, the weaker method is reported once through the
 * logger.
 *
 * @param options The project, the credentials, the webhook secrets and the settings.
 * @throws SubscriptionError with the invalid-configuration code, naming the offending options.
 */
export function revenueCatSource(options: RevenueCatSourceOptions): SubscriptionSource {
  const resolved = resolveRevenueCatOptions(options)
  reportWeakMethod(resolved)
  return new RevenueCatSource(resolved)
}
