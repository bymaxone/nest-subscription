/**
 * @fileoverview Unit tests for the memory of failed webhook events.
 *
 * Goal: an event is in one of three states, a successful removal forgets it, a failed one keeps
 * it with no removal in flight, a removal of an event that was forgotten or has a newer removal
 * changes nothing, and the memory is bounded and drops the oldest event first.
 * Mocks: none; the ledger is plain state.
 * @layer core
 */
import { UNRELEASED_EVENTS_BOUND, UnreleasedEvents } from './unreleased-events'

/** Starts a removal of the event, and returns the promise that identifies it. */
function begin(events: UnreleasedEvents, key: string): Promise<boolean> {
  const removal = Promise.resolve(false)
  events.begin(key, removal)
  return removal
}

describe('UnreleasedEvents', () => {
  // Scenario: a fresh ledger and an event it was never told about.
  it('knows nothing of an event until a removal is started for it', () => {
    const events = new UnreleasedEvents()
    expect(events.memoryOf('a')).toBe('none')
  })

  // Scenario: a removal started for one event leaves the others alone.
  it('has the event removing from the start of its removal, and no other event', () => {
    const events = new UnreleasedEvents()
    begin(events, 'a')
    expect(events.memoryOf('a')).toBe('removing')
    expect(events.memoryOf('b')).toBe('none')
  })

  // Scenario: a delivery that finds the removal in flight waits on the promise of that removal.
  it('hands out the removal in flight, and nothing once it settled', async () => {
    const events = new UnreleasedEvents()
    expect(events.retentionOf('a')).toBeUndefined()
    const removal = begin(events, 'a')
    expect(events.retentionOf('a')).toBe(removal)
    events.settled('a', removal, true)
    expect(events.retentionOf('a')).toBeUndefined()
    events.settled('b', begin(events, 'b'), false)
    expect(events.retentionOf('b')).toBeUndefined()
    await removal
  })

  // Scenario: the identifier is gone, so the next delivery is recorded and processed.
  it('forgets the event when its removal succeeded', () => {
    const events = new UnreleasedEvents()
    events.settled('a', begin(events, 'a'), true)
    expect(events.memoryOf('a')).toBe('none')
  })

  // Scenario: the identifier is still recorded, so a delivery restarts the removal.
  it('keeps the event, with no removal in flight, when its removal failed', () => {
    const events = new UnreleasedEvents()
    events.settled('a', begin(events, 'a'), false)
    expect(events.memoryOf('a')).toBe('failed')
  })

  // Scenario: the cleanup is retried by a delivery.
  it('has the event removing again when a removal is started after a failed one', () => {
    const events = new UnreleasedEvents()
    events.settled('a', begin(events, 'a'), false)
    begin(events, 'a')
    expect(events.memoryOf('a')).toBe('removing')
  })

  // Scenario: the older removal settles while the newer is in flight; the event stays removing.
  it('ignores the settlement of a removal that a newer removal replaced', () => {
    const events = new UnreleasedEvents()
    const older = begin(events, 'a')
    begin(events, 'a')
    events.settled('a', older, true)
    expect(events.memoryOf('a')).toBe('removing')
    events.settled('a', older, false)
    expect(events.memoryOf('a')).toBe('removing')
  })

  // Scenario: a removal that settles after the event was dropped past the bound, or after a
  // success, does not bring the event back.
  it('ignores the settlement of a removal of an event that was forgotten', () => {
    const events = new UnreleasedEvents()
    const removal = begin(events, 'a')
    events.settled('a', removal, true)
    events.settled('a', removal, false)
    expect(events.memoryOf('a')).toBe('none')
  })

  // Scenario: the newest events are kept, and an event whose removal starts again is the newest.
  it('keeps the bound many events and drops the oldest past it', () => {
    const events = new UnreleasedEvents()
    for (let n = 1; n <= UNRELEASED_EVENTS_BOUND; n += 1) begin(events, `e${String(n)}`)
    expect(events.memoryOf('e1')).toBe('removing')
    begin(events, 'e1')
    begin(events, 'extra')
    expect(events.memoryOf('e1')).toBe('removing')
    expect(events.memoryOf('e2')).toBe('none')
    expect(events.memoryOf('extra')).toBe('removing')
  })

  // Scenario: the oldest event is dropped with its removal in flight; its settlement, successful
  // or not, leaves it forgotten.
  it('settles the removal of a dropped event without effect', () => {
    const events = new UnreleasedEvents()
    const first = begin(events, 'e1')
    for (let n = 2; n <= UNRELEASED_EVENTS_BOUND + 1; n += 1) begin(events, `e${String(n)}`)
    expect(events.memoryOf('e1')).toBe('none')
    events.settled('e1', first, false)
    expect(events.memoryOf('e1')).toBe('none')
  })
})
