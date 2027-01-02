import { InvokeError, isCancellationError, isSuspension } from "@telorun/sdk";
import type { RealmInvitationKey, StoredInvitation } from "./invitation-contract.js";
import { isStoredInvitation } from "./stored-invitation.js";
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

type StoreNoun = "user store" | "invitation store";

/** What to raise for a store call that threw: a cancellation or suspension as it is, else the unavailable code with the failure as cause. */
export function storeFailure(describe: string, thrown: unknown, store: StoreNoun = "user store"): unknown {
  return failure(ERR_IDENTITY_STORE_UNAVAILABLE, `${describe}: the ${store} failed`, thrown);
}

/** What to raise for a lookup read that threw. */
export function lookupFailure(describe: string, thrown: unknown): unknown {
  return failure(ERR_IDENTITY_LOOKUP_UNAVAILABLE, `${describe}: a user lookup could not be read`, thrown);
}

/** The members that are a secret or say who somebody is; a message names their type only. */
const WITHHELD = new Set(["passwordHash", "identifier", "foldedIdentifier", "name", "foldedName", "claims", "email", "tokenDigest"]);

/** An answer as text for a message, without what it says about a person; a timestamp's integer must not make the message itself throw. */
function show(answer: unknown): string {
  return (
    JSON.stringify(answer, (key, value) => {
      if (WITHHELD.has(key) && value !== null) return `<${typeof value}>`;
      return typeof value === "bigint" ? value.toString() : value;
    }) ?? String(answer)
  );
}

function inconsistent(describe: string, answer: unknown, call: string, store: StoreNoun = "user store"): InvokeError {
  return new InvokeError(
    ERR_IDENTITY_STORE_INCONSISTENT,
    `${describe}: the ${store} answered ${show(answer)} for ${call}, which its contract rules out; repeating the call cannot help.`,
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

/** The same answer from a store asked as one: anything else is a broken store, not an unreadable lookup. */
export function readLookedUp(
  describe: string,
  answer: unknown,
): { outcome: "found"; user: LookedUpUser } | { outcome: "absent" } {
  const outcome = outcomeOf(answer);
  if (outcome === "absent") return { outcome };
  const user = (answer as { user?: unknown } | null)?.user;
  if (outcome === "found" && isLookedUpUser(user)) return { outcome, user };
  // The answer itself may hold a password hash, so only its outcome is named.
  throw inconsistent(describe, { outcome }, "a lookup");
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
): { outcome: "cursorInvalid" } | { outcome: "page"; users: readonly StoredUser[]; total: number; next?: string } {
  const outcome = outcomeOf(answer);
  if (outcome === "cursorInvalid") return { outcome };
  if (outcome === "page") {
    const { users, total, next } = answer as { users?: unknown; total?: unknown; next?: unknown };
    const count = typeof total === "bigint" ? Number(total) : total;
    if (
      Array.isArray(users) &&
      users.every(isStoredUser) &&
      typeof count === "number" &&
      Number.isSafeInteger(count) &&
      count >= 0 &&
      (next === undefined || typeof next === "string")
    ) {
      return next === undefined ? { outcome, users, total: count } : { outcome, users, total: count, next };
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

export function readPasswordReplaced(describe: string, answer: unknown): "replaced" | "changed" | "absent" {
  const outcome = outcomeOf(answer);
  if (outcome === "replaced" || outcome === "changed" || outcome === "absent") return outcome;
  throw inconsistent(describe, answer, "a password replacement");
}

export function readDeleted(describe: string, answer: unknown): { outcome: "absent" } | { outcome: "deleted" } {
  const outcome = outcomeOf(answer);
  if (outcome === "absent" || outcome === "deleted") return { outcome };
  throw inconsistent(describe, answer, "a delete");
}

/** The invitation an answer carries, held to what the call named. */
function invitationOf(
  describe: string,
  answer: unknown,
  call: string,
  match: { realm: string; id?: string; email?: string; tokenDigest?: string },
): StoredInvitation {
  const invitation = (answer as { invitation?: unknown }).invitation;
  if (
    !isStoredInvitation(invitation) ||
    invitation.realm !== match.realm ||
    (match.id !== undefined && invitation.id !== match.id) ||
    (match.email !== undefined && invitation.email !== match.email) ||
    (match.tokenDigest !== undefined && invitation.tokenDigest !== match.tokenDigest)
  ) {
    throw inconsistent(describe, answer, call, "invitation store");
  }
  return invitation;
}

export function readInvitationSaved(
  describe: string,
  answer: unknown,
  sent: { realm: string; email: string; tokenDigest: string },
): StoredInvitation {
  if (outcomeOf(answer) === "saved") return invitationOf(describe, answer, "a save", sent);
  throw inconsistent(describe, answer, "a save", "invitation store");
}

export function readInvitationFound(
  describe: string,
  answer: unknown,
  sent: RealmInvitationKey,
): { outcome: "absent" } | { outcome: "found"; invitation: StoredInvitation } {
  const outcome = outcomeOf(answer);
  if (outcome === "absent") return { outcome };
  if (outcome === "found") return { outcome, invitation: invitationOf(describe, answer, "a read", sent) };
  throw inconsistent(describe, answer, "a read", "invitation store");
}

export function readInvitationPage(
  describe: string,
  answer: unknown,
  sent: { realm: string },
):
  | { outcome: "cursorInvalid" }
  | { outcome: "page"; invitations: readonly StoredInvitation[]; total: number; next?: string } {
  const outcome = outcomeOf(answer);
  if (outcome === "cursorInvalid") return { outcome };
  if (outcome === "page") {
    const { invitations, total, next } = answer as { invitations?: unknown; total?: unknown; next?: unknown };
    const count = typeof total === "bigint" ? Number(total) : total;
    if (
      Array.isArray(invitations) &&
      invitations.every((invitation) => isStoredInvitation(invitation) && invitation.realm === sent.realm) &&
      typeof count === "number" &&
      Number.isSafeInteger(count) &&
      count >= 0 &&
      (next === undefined || typeof next === "string")
    ) {
      return next === undefined
        ? { outcome, invitations, total: count }
        : { outcome, invitations, total: count, next };
    }
  }
  throw inconsistent(describe, answer, "a listing", "invitation store");
}

export function readInvitationDeleted(describe: string, answer: unknown): "deleted" | "absent" {
  const outcome = outcomeOf(answer);
  if (outcome === "deleted" || outcome === "absent") return outcome;
  throw inconsistent(describe, answer, "a delete", "invitation store");
}
