import type { CelTimestamp, InvokeContext } from "@telorun/sdk";

/**
 * The user lookup and store interfaces (normative: `docs/store-contract.md`).
 *
 * A lookup or store keeps users and answers OUTCOMES, never a code; the
 * verifier and the operations own every code and every security behaviour. A
 * failure of the storage itself is thrown as it arrives. Every method takes the
 * calling invocation's context last, so a remote call can be cancelled with it.
 * Identifiers arrive in normal form (`Auth.normalizeIdentifier`) and are
 * compared as exact strings; a subject is the operation's minted `usr_…` text.
 */

/** A user as a lookup answers it to the verifier. */
export interface LookedUpUser {
  readonly subject: string;
  /** The stored hash, as `Crypto.PasswordHash` writes it; null when the user has no password. */
  readonly passwordHash: string | null;
  readonly disabled: boolean;
  readonly claims: Readonly<Record<string, unknown>>;
}

/** A user as a store holds it. */
export interface StoredUser {
  readonly subject: string;
  readonly identifier: string;
  readonly passwordHash: string | null;
  readonly claims: Readonly<Record<string, unknown>>;
  readonly disabledAt: CelTimestamp | null;
  readonly createdAt: CelTimestamp;
  readonly updatedAt: CelTimestamp;
}

/** The lookup level: what the verifier needs. */
export interface UserLookup {
  /** The user holding exactly this normal-form identifier, or absent. */
  findUser(
    identifier: string,
    ctx?: InvokeContext,
  ): Promise<{ outcome: "found"; user: LookedUpUser } | { outcome: "absent" }>;
  /** Optional; present on a store. Replaces `from` with `to` only while the stored hash is still `from`. */
  replacePasswordHash?(
    subject: string,
    request: { readonly from: string; readonly to: string },
    ctx?: InvokeContext,
  ): Promise<{ outcome: "replaced" } | { outcome: "changed" } | { outcome: "absent" }>;
}

export interface CreateUserRequest {
  readonly subject: string;
  readonly identifier: string;
  readonly passwordHash: string | null;
  readonly claims: Readonly<Record<string, unknown>>;
}

export interface UpdateUserRequest {
  readonly subject: string;
  /** A new normal-form identifier. */
  readonly identifier?: string;
  /** Replaces the claims whole. */
  readonly claims?: Readonly<Record<string, unknown>>;
  /** True sets `disabledAt` to the store's now unless already set; false clears it. */
  readonly disabled?: boolean;
}

export interface ListUsersRequest {
  /** 1 to 1000. */
  readonly limit: number;
  /** A tail this store returned as `next` (the last identifier); one it cannot read is `cursorInvalid`. */
  readonly after?: string;
}

/** The management level: create, read, list, change, set a hash and delete. */
export interface UserStore extends UserLookup {
  replacePasswordHash(
    subject: string,
    request: { readonly from: string; readonly to: string },
    ctx?: InvokeContext,
  ): Promise<{ outcome: "replaced" } | { outcome: "changed" } | { outcome: "absent" }>;
  /** `taken` when the identifier is held; the store writes the instants. */
  createUser(
    request: CreateUserRequest,
    ctx?: InvokeContext,
  ): Promise<{ outcome: "created"; user: StoredUser } | { outcome: "taken" }>;
  getUser(subject: string, ctx?: InvokeContext): Promise<{ outcome: "found"; user: StoredUser } | { outcome: "absent" }>;
  /** A page in identifier order; `next` only when more users exist. */
  listUsers(
    request: ListUsersRequest,
    ctx?: InvokeContext,
  ): Promise<{ outcome: "page"; users: readonly StoredUser[]; next?: string } | { outcome: "cursorInvalid" }>;
  /** `taken` when a rename's identifier is held by another user. */
  updateUser(
    request: UpdateUserRequest,
    ctx?: InvokeContext,
  ): Promise<{ outcome: "updated"; user: StoredUser } | { outcome: "absent" } | { outcome: "taken" }>;
  /** Sets the hash (null removes it) and `updatedAt`. */
  setPasswordHash(
    subject: string,
    passwordHash: string | null,
    ctx?: InvokeContext,
  ): Promise<{ outcome: "updated"; user: StoredUser } | { outcome: "absent" }>;
  deleteUser(subject: string, ctx?: InvokeContext): Promise<{ outcome: "deleted" } | { outcome: "absent" }>;
}

function hasMethods(value: unknown, names: readonly string[]): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    names.every((name) => typeof (value as Record<string, unknown>)[name] === "function")
  );
}

/** Recognised by shape, never by class: a store may live in another repository. */
export function isUserLookup(value: unknown): value is UserLookup {
  return hasMethods(value, ["findUser"]);
}

export function isUserStore(value: unknown): value is UserStore {
  return hasMethods(value, [
    "findUser",
    "replacePasswordHash",
    "createUser",
    "getUser",
    "listUsers",
    "updateUser",
    "setPasswordHash",
    "deleteUser",
  ]);
}
