/**
 * @fileoverview The two helpers a type test is written with. `pnpm typecheck` compiles this
 * directory through `tsconfig.types.json`; nothing here runs.
 * @layer repository
 */

/** `true` only when the two types are the same one, not merely assignable to each other. */
export type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

/** `true` when a value of the first type may be used where the second is expected. */
export type Assignable<From, To> = [From] extends [To] ? true : false

/** Compiles only when the check it is given came out `true`. */
export type Expect<T extends true> = T
