import type { LookedUpUser } from "./user-contract.js";

// The verifier's two decisions, kept apart from its I/O so the whole path table is checkable:
// which one hash a login verifies, and what its one verdict means.

/** What the lookups said for the presented identifier. `canReplace`: the lookup that holds the user can swap a stored hash. */
export type Lookup =
  | { kind: "invalid" }
  | { kind: "absent" }
  | { kind: "found"; user: LookedUpUser; canReplace: boolean };

/** What `Crypto.PasswordHash`'s `verify` answers. */
export interface Verdict {
  readonly valid: boolean;
  readonly rehash?: boolean;
}

export interface Decision {
  readonly answer: { refused: true; reason: "unknown" | "mismatch" | "disabled" } | { user: LookedUpUser };
  /** Set when the stored hash `from` is weaker than the hasher's current one. */
  readonly rehash?: { from: string };
}

/** The stored hash of a found user that has one, else the dummy: every login verifies exactly one hash. */
export function hashToVerify(lookup: Lookup, dummyHash: string): string {
  return lookup.kind === "found" && lookup.user.passwordHash !== null ? lookup.user.passwordHash : dummyHash;
}

/** The answer for a lookup and the one verdict on `hashToVerify`'s hash, and whether to swap the stored hash for a stronger one. */
export function decide(lookup: Lookup, verdict: Verdict): Decision {
  if (lookup.kind !== "found") return { answer: { refused: true, reason: "unknown" } };
  const stored = lookup.user.passwordHash;
  if (stored === null || !verdict.valid) return { answer: { refused: true, reason: "mismatch" } };
  const answer: Decision["answer"] = lookup.user.disabled ? { refused: true, reason: "disabled" } : { user: lookup.user };
  return verdict.rehash === true && lookup.canReplace ? { answer, rehash: { from: stored } } : { answer };
}
