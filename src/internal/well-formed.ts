/**
 * @fileoverview The one rule that says whether an identifier is well-formed UTF-16, so no
 * identifier that feeds a hash or a store or cache key can differ from another only by a lone
 * surrogate.
 * @layer internal
 *
 * A lone surrogate is legal in a JavaScript string but has no UTF-8 form: encoding it, as a hash
 * or a host's Redis or SQL driver does, writes the replacement character, so two identifiers that
 * differ only by a lone surrogate would share a digest or a key. Such an identifier is refused at
 * the boundary instead.
 */

/** A code unit of the surrogate range that is not half of a pair; the `u` flag pairs the rest. */
const LONE_SURROGATE = /\p{Surrogate}/u

/** Whether a string holds no lone surrogate. */
export function isWellFormed(value: string): boolean {
  return !LONE_SURROGATE.test(value)
}
