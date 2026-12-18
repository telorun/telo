/**
 * The `$ref` each canonicalized schema node was written with — what a
 * reference finding quotes and judges once canonicalization rewrote it — and
 * which nodes hold a minted `$ref`: one canonicalization wrote, an identity
 * never resolved by name again (`written-schema-id.ts`).
 *
 * Browser-safe.
 */

const authoredRefs = new WeakMap<object, string>();
const mintedRefs = new WeakSet<object>();

/** `node` was written with `ref`; a node already recorded keeps its first. */
export function recordAuthoredSchemaRef(node: object, ref: string): void {
  if (!authoredRefs.has(node)) authoredRefs.set(node, ref);
}

/** The `$ref` `node` was written with, where canonicalization rewrote it. */
export function authoredSchemaRef(node: object): string | undefined {
  return authoredRefs.get(node);
}

/** `node`'s `$ref` is the one canonicalization minted. */
export function markMintedSchemaRef(node: object): void {
  mintedRefs.add(node);
}

/** Whether `node`'s `$ref` is the one canonicalization minted. */
export function holdsMintedSchemaRef(node: object): boolean {
  return mintedRefs.has(node);
}

/** `copy` keeps `node`'s minted mark. */
export function carryMintedSchemaRef(node: object, copy: object): void {
  if (mintedRefs.has(node)) mintedRefs.add(copy);
}

/** `copy` keeps the `$ref` `node` was written with, and its minted mark. */
export function carryAuthoredSchemaRef(node: object, copy: object): void {
  const authored = authoredRefs.get(node);
  if (authored !== undefined) authoredRefs.set(copy, authored);
  if (mintedRefs.has(node)) mintedRefs.add(copy);
}
