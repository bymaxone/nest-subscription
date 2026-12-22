/**
 * @fileoverview Pins which accounts an event names: the last seen and first identifiers, every
 * alias, and both sides of a transfer; de-duplicated, case-sensitive, with anonymous identifiers
 * counted and kept out.
 * @layer revenuecat
 */
import { ANONYMOUS_PREFIX, LIST_FIELDS, SINGLE_FIELDS, affectedAccounts } from './affected-accounts'

describe('affectedAccounts', () => {
  // Scenario: the order of first appearance is the order of the fields, and a repeat is dropped.
  it('names the last seen identifier, the first one and every alias, once each, in order', () => {
    expect(
      affectedAccounts({ app_user_id: 'b', original_app_user_id: 'a', aliases: ['a', 'b', 'c'] })
    ).toStrictEqual({ accountIds: ['b', 'a', 'c'], anonymousCount: 0 })
  })

  // Scenario: a transfer event has the two lists and no App User ID of its own.
  it('names both the identifiers that lost and the identifiers that gained the purchases of a transfer', () => {
    expect(
      affectedAccounts({ transferred_from: ['from_1', 'from_2'], transferred_to: ['to_1'] })
    ).toStrictEqual({ accountIds: ['from_1', 'from_2', 'to_1'], anonymousCount: 0 })
  })

  // Scenario: App User IDs are case-sensitive.
  it('keeps the case of each identifier and treats two cases as two identifiers', () => {
    expect(
      affectedAccounts({ app_user_id: 'User', aliases: ['user', 'USER'] }).accountIds
    ).toStrictEqual(['User', 'user', 'USER'])
  })

  // Scenario: an anonymous identifier is no account of the host; two distinct ones are two.
  it('counts anonymous identifiers and leaves them out of the accounts', () => {
    expect(
      affectedAccounts({
        app_user_id: `${ANONYMOUS_PREFIX}one`,
        original_app_user_id: `${ANONYMOUS_PREFIX}two`,
        aliases: [`${ANONYMOUS_PREFIX}one`, 'real']
      })
    ).toStrictEqual({ accountIds: ['real'], anonymousCount: 2 })
  })

  // Scenario: the prefix must start the identifier.
  it('does not take an identifier that only contains the anonymous prefix for an anonymous one', () => {
    expect(affectedAccounts({ app_user_id: `x${ANONYMOUS_PREFIX}1` }).accountIds).toStrictEqual([
      `x${ANONYMOUS_PREFIX}1`
    ])
  })

  // Scenario: a malformed list never throws and never names an account that cannot exist.
  it('drops what is not an identifier: non-strings, empty strings, and values past the longest identifier', () => {
    expect(
      affectedAccounts({
        app_user_id: '',
        original_app_user_id: 7,
        aliases: [1, null, '', 'ok', 'x'.repeat(1501), 'y'.repeat(1500)],
        transferred_from: 'not a list',
        transferred_to: null
      })
    ).toStrictEqual({ accountIds: ['ok', 'y'.repeat(1500)], anonymousCount: 0 })
  })

  // Scenario: a field that holds identifiers but is not one of the five names no account, so the
  // set of fields read is fixed and a sixth cannot be added without this case failing.
  it('reads no field beyond the five it names', () => {
    expect(
      affectedAccounts({ extra: ['x'], previous_app_user_ids: ['y'], original_aliases: ['z'] })
    ).toStrictEqual({ accountIds: [], anonymousCount: 0 })
  })

  // Scenario: an event with no identifier field names no account.
  it('names nothing for an event that has no identifier', () => {
    expect(affectedAccounts({})).toStrictEqual({ accountIds: [], anonymousCount: 0 })
  })
})

describe('the event fields an account is read from', () => {
  // Scenario: the order of the fields is the order accounts first appear in, so a field that is
  // dropped, added, renamed or moved changes which accounts an event names.
  it('lists the fields that hold one identifier, in order', () => {
    expect(SINGLE_FIELDS).toStrictEqual(['app_user_id', 'original_app_user_id'])
  })

  // Scenario: the same for the list fields, which are read after the single ones.
  it('lists the fields that hold a list of identifiers, in order', () => {
    expect(LIST_FIELDS).toStrictEqual(['aliases', 'transferred_from', 'transferred_to'])
  })
})
