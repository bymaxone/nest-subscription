/**
 * @fileoverview Pins the guard against a stubbed service: a route without the decorator is left
 * alone, a request with no usable account is refused as unauthenticated before anything is read,
 * the three decisions map to their stable codes and statuses, a refusal body holds the code and
 * the message only, and every unexpected failure refuses.
 * @layer core
 */
import {
  ForbiddenException,
  HttpException,
  UnauthorizedException,
  type ExecutionContext
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host'
import { SubscriptionError } from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  createEmptySnapshot,
  type EntitlementState,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import { ManualClock } from '@bymax-one/nest-subscription/testing'

import type { AccountResolver } from './account-resolver.types'
import { EntitlementGuard, type GuardOptions, type GuardSnapshots } from './entitlement.guard'
import { REQUIRED_ENTITLEMENT_KEY, RequiresEntitlement } from './requires-entitlement.decorator'
import { ObserverBridge } from '../observer/observer-bridge'
import type { SubscriptionObserver } from '../observer/observer.types'

const T0 = '2026-01-01T00:00:00.000Z'

/** A controller with one protected handler, one unprotected one and a class-level default. */
function defineController() {
  class Controller {
    @RequiresEntitlement('premium')
    protectedHandler(): void {}

    openHandler(): void {}
  }
  return Controller
}

let Controller: ReturnType<typeof defineController>
beforeAll(() => {
  Controller = defineController()
})

/** An execution context of the given type for one handler of `Controller`. */
function contextOf(
  handler: () => void,
  type: string = 'http',
  controller: new () => object = Controller
): ExecutionContext {
  const host = new ExecutionContextHost([], controller, handler)
  host.setType(type)
  return host
}

/** A snapshot of `acc-1` holding the given entitlements, fetched now. */
function snapshotWith(...entitlements: EntitlementState[]): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({ accountId: 'acc-1', source: 'fake', fetchedAt: T0 }),
    entitlements
  }
}

/** The held `premium` entitlement, unless another end is given. */
function premium(active = true, until: string | null = null): EntitlementState {
  return {
    name: 'premium',
    active,
    until,
    grantingSubscriptionReference: active ? 'sub-1' : null,
    grantingSubscriptionReferences: active ? ['sub-1'] : []
  }
}

/** What a test arranges: the resolver, the service and the options, built into one guard. */
interface Rig {
  readonly guard: EntitlementGuard
  readonly clock: ManualClock
  readonly resolver: jest.Mock
  readonly getSnapshot: jest.Mock
}

/** Builds a guard whose resolver and service are mocks answering as given. */
function rig(
  resolved: unknown,
  snapshot: SubscriptionSnapshot | Error = snapshotWith(),
  options: Partial<GuardOptions> = {},
  observer: SubscriptionObserver | null = null
): Rig {
  const clock = new ManualClock(T0)
  const resolver = jest.fn((_context: ExecutionContext): unknown => resolved)
  const getSnapshot = jest.fn((): Promise<SubscriptionSnapshot> => {
    return snapshot instanceof Error ? Promise.reject(snapshot) : Promise.resolve(snapshot)
  })
  const snapshots: GuardSnapshots = { getSnapshot }
  const full: GuardOptions = {
    accountResolver: resolver as AccountResolver,
    multiTenant: false,
    failPolicy: 'refuse',
    lastKnownStateToleranceMs: 24 * 3_600_000,
    maxSnapshotAgeMs: 24 * 3_600_000,
    clock,
    ...options
  }
  return {
    guard: new EntitlementGuard(
      new Reflector(),
      snapshots,
      full,
      new ObserverBridge(observer, clock)
    ),
    clock,
    resolver,
    getSnapshot
  }
}

/** Runs the guard on the protected handler and returns what it threw, or `true`/`false`. */
async function outcome(guard: EntitlementGuard, context?: ExecutionContext): Promise<unknown> {
  try {
    return await guard.canActivate(context ?? contextOf(Controller.prototype.protectedHandler))
  } catch (error) {
    return error
  }
}

/** Asserts a refusal with the status and the catalogue code, and a body of exactly those. */
function expectRefusal(result: unknown, status: number, code: string): void {
  expect(result).toBeInstanceOf(HttpException)
  const refusal = result as HttpException
  expect(refusal.getStatus()).toBe(status)
  expect(refusal.getResponse()).toEqual(
    new SubscriptionError(code as SubscriptionError['code']).toJSON()
  )
}

describe('EntitlementGuard', () => {
  describe('a route without the decorator', () => {
    // Scenario: the handler names no entitlement; the guard returns true and calls neither the
    // resolver nor the service, so a global guard costs an unprotected route nothing.
    it('is allowed without resolving an account or reading a snapshot', async () => {
      const { guard, resolver, getSnapshot } = rig(null)
      await expect(guard.canActivate(contextOf(Controller.prototype.openHandler))).resolves.toBe(
        true
      )
      expect(resolver).not.toHaveBeenCalled()
      expect(getSnapshot).not.toHaveBeenCalled()
    })
  })

  describe('a request with no usable account', () => {
    // Scenario: the resolver answers with something that is not an account; the guard answers
    // 401 with the catalogue's account code before the service is asked anything.
    it.each([
      ['null', null],
      ['undefined', undefined],
      ['a string', 'acc-1'],
      ['a number', 42],
      ['an empty object', {}],
      ['an empty identifier', { accountId: '' }],
      ['a blank identifier', { accountId: '   ' }],
      ['a numeric identifier', { accountId: 7 }],
      ['a numeric tenant', { accountId: 'acc-1', tenantId: 3 }],
      ['a blank tenant', { accountId: 'acc-1', tenantId: '  ' }],
      ['a null tenant', { accountId: 'acc-1', tenantId: null }]
    ])('is refused as unauthenticated for %s', async (_title, resolved) => {
      const { guard, getSnapshot } = rig(resolved, snapshotWith(premium()))
      expectRefusal(await outcome(guard), 401, SUBSCRIPTION_ERROR_CODES.UNAUTHENTICATED)
      expect(getSnapshot).not.toHaveBeenCalled()
    })

    // Scenario: the resolver is asynchronous and finds no account.
    it('is refused as unauthenticated when the resolver answers with a promise of null', async () => {
      const { guard } = rig(Promise.resolve(null), snapshotWith(premium()))
      expectRefusal(await outcome(guard), 401, SUBSCRIPTION_ERROR_CODES.UNAUTHENTICATED)
    })

    // Scenario: the host is multi-tenant and the resolver names an account without a tenant;
    // the guard does not guess a tenant and does not let the service throw for it.
    it('is refused as unauthenticated when a multi-tenant host resolves no tenant', async () => {
      const { guard, getSnapshot } = rig({ accountId: 'acc-1' }, snapshotWith(premium()), {
        multiTenant: true
      })
      expectRefusal(await outcome(guard), 401, SUBSCRIPTION_ERROR_CODES.UNAUTHENTICATED)
      expect(getSnapshot).not.toHaveBeenCalled()
    })

    // Scenario: a protected handler is reached through another transport; the guard resolves
    // nothing there and refuses.
    it('is refused as unauthenticated outside an HTTP context, without calling the resolver', async () => {
      const { guard, resolver } = rig({ accountId: 'acc-1' }, snapshotWith(premium()))
      const result = await outcome(guard, contextOf(Controller.prototype.protectedHandler, 'rpc'))
      expectRefusal(result, 401, SUBSCRIPTION_ERROR_CODES.UNAUTHENTICATED)
      expect(resolver).not.toHaveBeenCalled()
    })
  })

  describe('a request with an account', () => {
    // Scenario: the snapshot holds `premium` with no end.
    it('is allowed when the entitlement is held', async () => {
      const { guard } = rig({ accountId: 'acc-1' }, snapshotWith(premium()))
      expect(await outcome(guard)).toBe(true)
    })

    // Scenario: the resolver result carries extra properties; only the account and the tenant
    // reach the service, so nothing else of the result decides what is read.
    it('asks the service for exactly the account and tenant the resolver named', async () => {
      const resolved = { accountId: 'acc-1', tenantId: 't-1', role: 'admin' }
      const { guard, getSnapshot } = rig(resolved, snapshotWith(premium()), { multiTenant: true })
      expect(await outcome(guard)).toBe(true)
      expect(getSnapshot).toHaveBeenCalledTimes(1)
      expect(getSnapshot).toHaveBeenCalledWith({ accountId: 'acc-1', tenantId: 't-1' })
    })

    // Scenario: a single-tenant resolver answers with an identifier only; the service gets an
    // object with exactly that one property, not one carrying an undefined tenant.
    it('passes an account without a tenant property when the resolver named no tenant', async () => {
      const { guard, getSnapshot } = rig({ accountId: 'acc-1' }, snapshotWith(premium()))
      expect(await outcome(guard)).toBe(true)
      expect(getSnapshot.mock.calls).toStrictEqual([[{ accountId: 'acc-1' }]])
    })

    // Scenario: the resolver is the host's way to reach the request, so it gets the context.
    it('hands the resolver the execution context of the request', async () => {
      const { guard, resolver } = rig({ accountId: 'acc-1' }, snapshotWith(premium()))
      const context = contextOf(Controller.prototype.protectedHandler)
      await outcome(guard, context)
      expect(resolver).toHaveBeenCalledWith(context)
    })

    // Scenario: an account with nothing stored; 403 with the "required" code, which is not the
    // "gives no access" code.
    it('is refused as entitlement required when the account has no such entitlement', async () => {
      const { guard } = rig({ accountId: 'acc-1' }, snapshotWith())
      expectRefusal(await outcome(guard), 403, SUBSCRIPTION_ERROR_CODES.ENTITLEMENT_REQUIRED)
    })

    // Scenario: the entitlement is listed and inactive, for example on hold; 403 with the
    // "gives no access" code.
    it('is refused as no access when a subscription grants it and gives no access', async () => {
      const { guard } = rig({ accountId: 'acc-1' }, snapshotWith(premium(false)))
      expectRefusal(await outcome(guard), 403, SUBSCRIPTION_ERROR_CODES.NO_ACCESS)
    })

    // Scenario: `until` is one minute after the clock's now; the same snapshot allows, then
    // refuses once the manual clock reaches the end. Only the clock moves.
    it('decides by the injected clock: held before the end instant, refused from it on', async () => {
      const until = '2026-01-01T00:01:00.000Z'
      const { guard, clock } = rig({ accountId: 'acc-1' }, snapshotWith(premium(true, until)))
      expect(await outcome(guard)).toBe(true)
      clock.set(until)
      expectRefusal(await outcome(guard), 403, SUBSCRIPTION_ERROR_CODES.NO_ACCESS)
    })

    /** The account and tenant every refusal below must keep out of its body. */
    const secretive = { accountId: 'acc-secret-9', tenantId: 'tenant-secret-9' }
    const staleOptions = { maxSnapshotAgeMs: 3_600_000, failPolicy: 'refuse' as const }

    /** One way to refuse each: the guard's outcome, the status it must answer and the rig. */
    const refusals: ReadonlyArray<readonly [string, number, () => Promise<unknown>]> = [
      [
        'no account resolved',
        401,
        () => outcome(rig(null, snapshotWith(premium()), { multiTenant: true }).guard)
      ],
      [
        'a tenant missing in a multi-tenant host',
        401,
        () =>
          outcome(
            rig({ accountId: secretive.accountId }, snapshotWith(premium()), { multiTenant: true })
              .guard
          )
      ],
      [
        'the entitlement required',
        403,
        () => outcome(rig(secretive, snapshotWith(), { multiTenant: true }).guard)
      ],
      [
        'no access',
        403,
        () => outcome(rig(secretive, snapshotWith(premium(false)), { multiTenant: true }).guard)
      ],
      [
        'the store down',
        503,
        () =>
          outcome(
            rig(secretive, new Error('store down for acc-secret-9'), { multiTenant: true }).guard
          )
      ],
      [
        'a stale snapshot under refuse',
        503,
        async () => {
          const built = rig(secretive, snapshotWith(premium()), {
            ...staleOptions,
            multiTenant: true
          })
          built.clock.advance(2 * 3_600_000)
          return outcome(built.guard)
        }
      ],
      [
        'an unexpected error of the resolver',
        503,
        () =>
          outcome(
            rig(null, snapshotWith(premium()), {
              accountResolver: (): never => {
                throw new Error('resolver broke for acc-secret-9 in tenant-secret-9')
              }
            }).guard
          )
      ]
    ]

    // Scenario: every kind of refusal the guard produces (401, both 403s, and the 503 of the
    // store down, a stale snapshot under refuse and an unexpected error), each swept for the
    // account, the tenant and the entitlement name; the body is the code and the message.
    it.each(refusals)(
      'puts no account, tenant or entitlement name in the body of a refusal for %s',
      async (_title, status, run) => {
        const refusal = (await run()) as HttpException
        expect(refusal.getStatus()).toBe(status)
        const body = refusal.getResponse()
        expect(JSON.stringify(body)).not.toMatch(/secret-9|premium/)
        expect(Object.keys(body)).toEqual(['code', 'message'])
      }
    )
  })

  describe('the fail policy', () => {
    const HOUR_MS = 3_600_000
    /** Options with a one-hour maximum age and a three-hour tolerance. */
    const windows = { maxSnapshotAgeMs: HOUR_MS, lastKnownStateToleranceMs: 3 * HOUR_MS }

    // Scenario: the service rejects because the store threw and no cache answered; with no
    // snapshot at all neither policy has anything to trust.
    it.each(['refuse', 'last_known_state'] as const)(
      'refuses as source unavailable under %s when the store cannot be read',
      async (failPolicy) => {
        const { guard } = rig({ accountId: 'acc-1' }, new Error('store down'), {
          ...windows,
          failPolicy
        })
        expectRefusal(await outcome(guard), 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
      }
    )

    // Scenario: the store is readable and holds nothing for the account; the service reads
    // that as the empty snapshot, which is "no subscription", not a failure of the store.
    it.each(['refuse', 'last_known_state'] as const)(
      'refuses as entitlement required under %s when the store answers with no record',
      async (failPolicy) => {
        const { guard } = rig({ accountId: 'acc-1' }, snapshotWith(), { ...windows, failPolicy })
        expectRefusal(await outcome(guard), 403, SUBSCRIPTION_ERROR_CODES.ENTITLEMENT_REQUIRED)
      }
    )

    // Scenario: the snapshot is as old as the maximum age allows; staleness starts after it, so
    // the ordinary decision applies and the policy is not consulted.
    it('trusts a snapshot aged exactly the maximum age: it is not stale', async () => {
      const { guard, clock } = rig({ accountId: 'acc-1' }, snapshotWith(premium()), windows)
      clock.advance(HOUR_MS)
      expect(await outcome(guard)).toBe(true)
    })

    // Scenario: one millisecond past the maximum age the snapshot cannot be shown current; the
    // default policy refuses although the stored state says "held".
    it('refuses a stale snapshot under refuse even though it holds the entitlement', async () => {
      const { guard, clock } = rig({ accountId: 'acc-1' }, snapshotWith(premium()), windows)
      clock.advance(HOUR_MS + 1)
      expectRefusal(await outcome(guard), 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    })

    // Scenario: past the maximum age and judged by the tolerance, strictly younger than it.
    it.each([
      ['one millisecond younger than the tolerance', 3 * HOUR_MS - 1, true],
      ['exactly the tolerance', 3 * HOUR_MS, false],
      ['one millisecond older than the tolerance', 3 * HOUR_MS + 1, false]
    ])('under last_known_state a stale snapshot %s is trusted: %s', async (_title, ageMs, ok) => {
      const { guard, clock } = rig({ accountId: 'acc-1' }, snapshotWith(premium()), {
        ...windows,
        failPolicy: 'last_known_state'
      })
      clock.advance(ageMs)
      const result = await outcome(guard)
      if (ok) expect(result).toBe(true)
      else expectRefusal(result, 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    })

    // Scenario: the stale snapshot is within the tolerance but its entitlement is not held; the
    // policy lets the snapshot be read, it does not turn a refusal into access.
    it('still decides on the entitlement for a trusted stale snapshot', async () => {
      const { guard, clock } = rig({ accountId: 'acc-1' }, snapshotWith(premium(false)), {
        ...windows,
        failPolicy: 'last_known_state'
      })
      clock.advance(2 * HOUR_MS)
      expectRefusal(await outcome(guard), 403, SUBSCRIPTION_ERROR_CODES.NO_ACCESS)
    })

    // Scenario: within the tolerance but past the entitlement's own end; the end still counts.
    it('applies the end instant of the entitlement to a trusted stale snapshot', async () => {
      const until = '2026-01-01T01:30:00.000Z'
      const { guard, clock } = rig({ accountId: 'acc-1' }, snapshotWith(premium(true, until)), {
        ...windows,
        failPolicy: 'last_known_state'
      })
      clock.advance(2 * HOUR_MS)
      expectRefusal(await outcome(guard), 403, SUBSCRIPTION_ERROR_CODES.NO_ACCESS)
    })

    // Scenario: a corrupted option value never trusts anything.
    it('refuses a stale snapshot for a policy value that is not one of the two', async () => {
      const { guard, clock } = rig({ accountId: 'acc-1' }, snapshotWith(premium()), {
        ...windows,
        failPolicy: 'allow' as GuardOptions['failPolicy']
      })
      clock.advance(2 * HOUR_MS)
      expectRefusal(await outcome(guard), 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    })

    // Scenario: the service hands back a snapshot whose age cannot be computed; the guard
    // cannot judge it and refuses instead of letting the error escape or allowing.
    it.each(['refuse', 'last_known_state'] as const)(
      'refuses under %s a snapshot whose fetch instant cannot be read',
      async (failPolicy) => {
        const broken = { ...snapshotWith(premium()), fetchedAt: 'not-a-date' }
        const { guard } = rig({ accountId: 'acc-1' }, broken, { ...windows, failPolicy })
        expectRefusal(await outcome(guard), 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
      }
    )
  })

  describe('the decision clock', () => {
    // Scenario: the snapshot read is held by the test; the manual clock passes the entitlement's
    // end while it is held; once released the request is refused, not decided on the instant
    // taken before the read.
    it('reads the clock after the snapshot, so an end passed during the read refuses', async () => {
      const until = '2026-01-01T00:01:00.000Z'
      const { guard, clock, getSnapshot } = rig({ accountId: 'acc-1' })
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let started: () => void = () => undefined
      const reading = new Promise<void>((resolve) => {
        started = resolve
      })
      getSnapshot.mockImplementation(async () => {
        started()
        await held
        return snapshotWith(premium(true, until))
      })
      const pending = outcome(guard)
      await reading
      clock.set(until)
      release()
      expectRefusal(await pending, 403, SUBSCRIPTION_ERROR_CODES.NO_ACCESS)
    })

    // Scenario: a stale snapshot whose entitlement has no end, and a clock that cannot say what
    // time it is; staleness and the end instant cannot be judged, so the guard refuses.
    it.each([
      ['an invalid date', (): Date => new Date(Number.NaN)],
      ['an infinite date', (): Date => new Date(Infinity)],
      ['a value that is not a date', (): Date => Object.create(null)]
    ])('refuses as source unavailable when the clock gives %s', async (_title, now) => {
      const stale = { ...snapshotWith(premium()), fetchedAt: '2020-01-01T00:00:00.000Z' }
      const { guard } = rig({ accountId: 'acc-1' }, stale, {
        clock: { now },
        failPolicy: 'last_known_state'
      })
      expectRefusal(await outcome(guard), 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    })
  })

  describe("a resolver's own HTTP exception", () => {
    // Scenario: the host's resolver refuses its own way; that exception, with its own body,
    // leaves the guard, and nothing is read from the store.
    it.each([
      [
        'an unauthorized exception thrown',
        (): never => {
          throw new UnauthorizedException('no token')
        },
        401
      ],
      [
        'a forbidden exception rejected',
        (): Promise<never> => Promise.reject(new ForbiddenException('banned')),
        403
      ],
      [
        'status 400',
        (): never => {
          throw new HttpException('bad', 400)
        },
        400
      ],
      [
        'status 599',
        (): never => {
          throw new HttpException('edge', 599)
        },
        599
      ]
    ])('leaves %s unchanged', async (_title, resolver, status) => {
      const { guard, getSnapshot } = rig(null, snapshotWith(premium()), {
        accountResolver: resolver
      })
      const result = await outcome(guard)
      expect(result).toBeInstanceOf(HttpException)
      expect((result as HttpException).getStatus()).toBe(status)
      expect((result as HttpException).getResponse()).not.toEqual(
        new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE).toJSON()
      )
      expect(getSnapshot).not.toHaveBeenCalled()
    })

    // Scenario: identity and body of the host's exception are untouched.
    it('returns the very exception the resolver threw', async () => {
      const thrown = new UnauthorizedException({ hint: 'sign in' })
      const { guard } = rig(null, snapshotWith(premium()), {
        accountResolver: (): never => {
          throw thrown
        }
      })
      expect(await outcome(guard)).toBe(thrown)
    })

    // Scenario: a status outside 400 to 599 is not a refusal the host can mean; it is an
    // unexpected failure.
    it.each([199, 200, 302, 399, 600])(
      'refuses with the catalogue body for an HTTP exception of status %d',
      async (status) => {
        const { guard } = rig(null, snapshotWith(premium()), {
          accountResolver: (): never => {
            throw new HttpException('x', status)
          }
        })
        expectRefusal(await outcome(guard), 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
      }
    )

    // Scenario: only HTTP exceptions pass through.
    it('refuses with the catalogue body for a plain error of the resolver', async () => {
      const { guard } = rig(null, snapshotWith(premium()), {
        accountResolver: (): never => {
          throw new Error('broke')
        }
      })
      expectRefusal(await outcome(guard), 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    })

    // Scenario: the snapshot read throws an UnauthorizedException; only the resolver's errors
    // pass through, so the guard's own refusal answers.
    it('does not pass through an HTTP exception of the store or the service', async () => {
      const { guard } = rig({ accountId: 'acc-1' }, new UnauthorizedException('store says no'))
      expectRefusal(await outcome(guard), 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    })
  })

  describe('an unexpected failure', () => {
    // Scenario: whatever the resolver throws, the guard answers 503 with the catalogue body; the
    // host's own exception and its detail never reach the response.
    it.each([
      [
        'a resolver that throws',
        (): never => {
          throw new Error('resolver broke')
        }
      ],
      [
        'a resolver that rejects',
        (): Promise<never> => Promise.reject(new Error('resolver broke'))
      ],
      [
        'a resolver that throws an HTTP exception outside 400 to 599',
        (): never => {
          throw new HttpException({ detail: 'acc-secret-9 is moved' }, 302)
        }
      ]
    ])('refuses as source unavailable for %s', async (_title, resolver) => {
      const { guard, getSnapshot } = rig(null, snapshotWith(premium()), {
        accountResolver: resolver
      })
      const result = await outcome(guard)
      expectRefusal(result, 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
      expect(JSON.stringify((result as HttpException).getResponse())).not.toMatch(/secret-9/)
      expect(getSnapshot).not.toHaveBeenCalled()
    })

    // Scenario: the read of the snapshot fails; the guard does not allow and does not leak the error.
    it('refuses as source unavailable when the service throws', async () => {
      const { guard } = rig({ accountId: 'acc-1' }, new Error('store exploded with acc-secret-9'))
      const result = await outcome(guard)
      expectRefusal(result, 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    })

    // Scenario: something that is not an entitlement name sits at the decorator's key; the
    // guard cannot know what the route needs and refuses.
    it('refuses as source unavailable when the metadata under the key is not a name', async () => {
      class Odd {
        handler(): void {}
      }
      Reflect.defineMetadata(REQUIRED_ENTITLEMENT_KEY, 7, Odd.prototype.handler)
      const { guard, resolver } = rig({ accountId: 'acc-1' }, snapshotWith(premium()))
      const result = await outcome(guard, contextOf(Odd.prototype.handler, 'http', Odd))
      expectRefusal(result, 503, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
      expect(resolver).not.toHaveBeenCalled()
    })
  })
})

describe('EntitlementGuard observer', () => {
  /** What the observer was told by one request, as `[outcome, code]` pairs. */
  async function decisions(
    resolved: unknown,
    snapshot: SubscriptionSnapshot | Error,
    options: Partial<GuardOptions> = {},
    handler: () => void = Controller.prototype.protectedHandler
  ): Promise<unknown[][]> {
    const onGuardDecision = jest.fn()
    const { guard } = rig(resolved, snapshot, options, { onGuardDecision })
    await outcome(guard, contextOf(handler))
    return onGuardDecision.mock.calls.map(([event]) => [event.outcome, event.code])
  }

  // Scenario: the account holds the entitlement.
  it('reports an allowed request with no code', async () => {
    expect(await decisions({ accountId: 'acc-1' }, snapshotWith(premium()))).toStrictEqual([
      ['allowed', null]
    ])
  })

  // Scenario: the two refusals of the decision.
  it.each([
    ['no subscription', () => snapshotWith(), SUBSCRIPTION_ERROR_CODES.ENTITLEMENT_REQUIRED],
    [
      'a subscription that gives no access',
      () => snapshotWith(premium(false)),
      SUBSCRIPTION_ERROR_CODES.NO_ACCESS
    ]
  ])('reports a refusal with the catalogue code for %s', async (_title, snapshot, code) => {
    expect(await decisions({ accountId: 'acc-1' }, snapshot())).toStrictEqual([['refused', code]])
  })

  // Scenario: the resolver yields nothing.
  it('reports a refusal as unauthenticated when no account resolves', async () => {
    expect(await decisions(null, snapshotWith(premium()))).toStrictEqual([
      ['refused', SUBSCRIPTION_ERROR_CODES.UNAUTHENTICATED]
    ])
  })

  // Scenario: the snapshot read fails and the fail policy refuses.
  it('reports a refusal as unavailable when the store cannot be read under the default policy', async () => {
    expect(await decisions({ accountId: 'acc-1' }, new Error('store down'))).toStrictEqual([
      ['refused', SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE]
    ])
  })

  // Scenario: the resolver throws an HTTP exception; its refusal is the host's own, so there is
  // no catalogue code to report.
  it('reports a refusal with no code when the host resolver refuses by its own exception', async () => {
    const resolver = (): never => {
      throw new HttpException('mine', 451)
    }
    const onGuardDecision = jest.fn()
    const { guard } = rig(
      null,
      snapshotWith(premium()),
      { accountResolver: resolver },
      { onGuardDecision }
    )
    await outcome(guard)
    expect(onGuardDecision).toHaveBeenCalledWith({ outcome: 'refused', code: null })
  })

  // Scenario: the guard does not decide on an unprotected route.
  it('reports nothing for a route without the decorator', async () => {
    expect(
      await decisions({ accountId: 'acc-1' }, snapshotWith(), {}, Controller.prototype.openHandler)
    ).toStrictEqual([])
  })

  // Scenario: the observer throws on an allowed request; the guard still allows it.
  it('does not let an observer that throws change the decision', async () => {
    const { guard } = rig(
      { accountId: 'acc-1' },
      snapshotWith(premium()),
      {},
      {
        onGuardDecision: () => {
          throw new Error('observer broke')
        }
      }
    )
    await expect(guard.canActivate(contextOf(Controller.prototype.protectedHandler))).resolves.toBe(
      true
    )
  })
})
