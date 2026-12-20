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

/**
 * Whether a string holds no lone surrogate. This is the platform's own `String.prototype.isWellFormed`,
 * kept behind one function so every boundary names the same rule.
 */
export function isWellFormed(value: string): boolean {
  return value.isWellFormed()
}
