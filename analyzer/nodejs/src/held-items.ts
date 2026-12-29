/**
 * The items a list holds. A region of a declaration keeps an item at its own
 * index and nothing at the others, so a walk over such a list visits what it
 * holds rather than its whole length.
 *
 * Browser-safe.
 */

/** Every index of `list` holding an item, ascending. */
export function heldIndices(list: readonly unknown[]): Iterable<number> {
  return list.length === 0 || 0 in list ? list.keys() : Object.keys(list).map(Number);
}
