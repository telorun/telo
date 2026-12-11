import { InvokeError, isCancellationError, isSuspension } from "@telorun/sdk";
import { isStoredUser } from "./stored-user.js";
import type { LookedUpUser, StoredUser } from "./user-contract.js";

export const ERR_IDENTITY_STORE_UNAVAILABLE = "ERR_IDENTITY_STORE_UNAVAILABLE";
/** Terminal: a store answered with something its contract rules out. */
export const ERR_IDENTITY_STORE_INCONSISTENT = "ERR_IDENTITY_STORE_INCONSISTENT";
export const ERR_IDENTITY_LOOKUP_UNAVAILABLE = "ERR_IDENTITY_LOOKUP_UNAVAILABLE";

// Every reading of what a store or lookup said or threw, once, for every operation and the verifier.
// Pure: each takes the value and returns the reading or the error to raise.

function failure(code: string, what: string, thrown: unknown): unknown {
  if (isCancellationError(thrown) || isSuspension(thrown)) return thrown;
  const reason = thrown instanceof Error ? thrown.message : String(thrown);
  return new InvokeError(code, `${what} — ${reason}`, undefined, { cause: thrown });
}

/** What to raise for a store call that threw: a cancellation or suspension as it is, else the unavailable code with the failure as cause. */
export function storeFailure(describe: string, thrown: unknown): unknown {
  return failure(ERR_IDENTITY_STORE_UNAVAILABLE, `${describe}: the user store failed`, thrown);
}

/** What to raise for a lookup read that threw. */
export function lookupFailure(describe: string, thrown: unknown): unknown {
  return failure(ERR_IDENTITY_LOOKUP_UNAVAILABLE, `${describe}: a user lookup could not be read`, thrown);
}

/** An answer as text for a message; a timestamp's integer must not make the message itself throw. */
function show(answer: unknown): string {
  return JSON.stringify(answer, (key, value) => (typeof value === "bigint" ? value.toString() : value)) ?? String(answer);
}

function inconsistent(describe: string, answer: unknown, call: string): InvokeError {
  return new InvokeError(
    ERR_IDENTITY_STORE_INCONSISTENT,
    `${describe}: the user store answered ${show(answer)} for ${call}, which its contract rules out; repeating the call cannot help.`,
  );
}

function outcomeOf(answer: unknown): unknown {
  return typeof answer === "object" && answer !== null ? (answer as { outcome?: unknown }).outcome : undefined;
}

function isLookedUpUser(value: unknown): value is LookedUpUser {
  if (typeof value !== "object" || value === null) return false;
  const user = value as Record<string, unknown>;
  return (
    typeof user.subject === "string" &&
    (user.passwordHash === null || typeof user.passwordHash === "string") &&
    typeof user.disabled === "boolean" &&
    typeof user.claims === "object" &&
    user.claims !== null &&
    !Array.isArray(user.claims)
  );
}

/** A lookup's answer: a user or absent; anything else is a lookup that cannot be read. */
export function readLookupAnswer(
  describe: string,
  answer: unknown,
): { outcome: "found"; user: LookedUpUser } | { outcome: "absent" } {
  const outcome = outcomeOf(answer);
  if (outcome === "absent") return { outcome };
  if (outcome === "found" && isLookedUpUser((answer as { user?: unknown }).user)) {
    return { outcome, user: (answer as { user: LookedUpUser }).user };
  }
  throw new InvokeError(
    ERR_IDENTITY_LOOKUP_UNAVAILABLE,
    `${describe}: a user lookup answered outside its contract: ${show(answer)}.`,
  );
}

/** The user an answer carries, held to the subject (and identifier) the call named. */
function userOf(
  describe: string,
  answer: unknown,
  call: string,
  match: { subject?: string; identifier?: string },
): StoredUser {
  const user = (answer as { user?: unknown }).user;
  if (
    !isStoredUser(user) ||
    (match.subject !== undefined && user.subject !== match.subject) ||
    (match.identifier !== undefined && user.identifier !== match.identifier)
  ) {
    throw inconsistent(describe, answer, call);
  }
  return user;
}

export function readCreated(
  describe: string,
  answer: unknown,
  sent: { subject: string; identifier: string },
): { outcome: "taken" } | { outcome: "created"; user: StoredUser } {
  const outcome = outcomeOf(answer);
  if (outcome === "taken") return { outcome };
  if (outcome === "created") return { outcome, user: userOf(describe, answer, "a create", sent) };
  throw inconsistent(describe, answer, "a create");
}

export function readFound(
  describe: string,
  answer: unknown,
  sent: { subject: string },
): { outcome: "absent" } | { outcome: "found"; user: StoredUser } {
  const outcome = outcomeOf(answer);
  if (outcome === "absent") return { outcome };
  if (outcome === "found") return { outcome, user: userOf(describe, answer, "a read", sent) };
  throw inconsistent(describe, answer, "a read");
}

export function readPage(
  describe: string,
  answer: unknown,
): { outcome: "cursorInvalid" } | { outcome: "page"; users: readonly StoredUser[]; next?: string } {
  const outcome = outcomeOf(answer);
  if (outcome === "cursorInvalid") return { outcome };
  if (outcome === "page") {
    const { users, next } = answer as { users?: unknown; next?: unknown };
    if (Array.isArray(users) && users.every(isStoredUser) && (next === undefined || typeof next === "string")) {
      return next === undefined ? { outcome, users } : { outcome, users, next };
    }
  }
  throw inconsistent(describe, answer, "a listing");
}

/** `taken` answers a rename only: with no identifier sent it is outside the contract. */
export function readUpdated(
  describe: string,
  answer: unknown,
  sent: { subject: string; identifier?: string },
): { outcome: "absent" } | { outcome: "taken" } | { outcome: "updated"; user: StoredUser } {
  const outcome = outcomeOf(answer);
  if (outcome === "absent") return { outcome };
  if (outcome === "taken" && sent.identifier !== undefined) return { outcome };
  if (outcome === "updated") {
    return { outcome, user: userOf(describe, answer, "an update", sent) };
  }
  throw inconsistent(describe, answer, "an update");
}

export function readPasswordSet(
  describe: string,
  answer: unknown,
  sent: { subject: string },
): { outcome: "absent" } | { outcome: "updated"; user: StoredUser } {
  const outcome = outcomeOf(answer);
  if (outcome === "absent") return { outcome };
  if (outcome === "updated") return { outcome, user: userOf(describe, answer, "a password change", sent) };
  throw inconsistent(describe, answer, "a password change");
}

export function readDeleted(describe: string, answer: unknown): { outcome: "absent" } | { outcome: "deleted" } {
  const outcome = outcomeOf(answer);
  if (outcome === "absent" || outcome === "deleted") return { outcome };
  throw inconsistent(describe, answer, "a delete");
}
