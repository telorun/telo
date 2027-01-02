import type { CelTimestamp, InvokeContext, ResourceContext } from "@telorun/sdk";
import { answeredAbi, hasMethods, resolveContractStore } from "./store-generation.js";

export { ERR_IDENTITY_STORE_ABI_UNSUPPORTED } from "./store-generation.js";

/** The contract generation this module reads; `abi()` of every user store answers it.
 *  A change a store must honour moves it to `user_store-2`. */
export const USER_STORE_ABI = "user_store-1";

/**
 * The user lookup and store interfaces (normative: `docs/store-contract.md`).
 *
 * A lookup or store keeps users and answers OUTCOMES, never a code; the
 * verifier and the operations own every code and every security behaviour. A
 * failure of the storage itself is thrown as it arrives. Every method takes the
 * calling invocation's context last, so a remote call can be cancelled with it.
 * Identifiers arrive in normal form (`Auth.normalizeIdentifier`) and are
 * compared as exact strings. Folded texts and a search arrive folded
 * (`foldForSearch`): a store stores and compares the forms it is given. A
 * subject is the operation's minted `usr_…` text.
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
  /** The person's name as written; null when they have none. */
  readonly name: string | null;
  /** When the identifier was proven to be theirs; null while it was not. */
  readonly emailVerifiedAt: CelTimestamp | null;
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
  /** `identifier` folded, for searching only; never an identity and never answered. */
  readonly foldedIdentifier: string;
  readonly name: string | null;
  /** `name` folded, for searching and sorting; null with it, and never answered. */
  readonly foldedName: string | null;
  readonly emailVerifiedAt: CelTimestamp | null;
  readonly passwordHash: string | null;
  readonly claims: Readonly<Record<string, unknown>>;
}

export interface UpdateUserRequest {
  readonly subject: string;
  /** A new normal-form identifier. One other than the held one clears
   *  `emailVerifiedAt`, unless the request writes it, in the same atomic change. */
  readonly identifier?: string;
  /** Sent together with `identifier`. */
  readonly foldedIdentifier?: string;
  /** Sent together with `foldedName`; null clears both. */
  readonly name?: string | null;
  readonly foldedName?: string | null;
  /** Null clears it. */
  readonly emailVerifiedAt?: CelTimestamp | null;
  /** Replaces the claims whole. */
  readonly claims?: Readonly<Record<string, unknown>>;
  /** True sets `disabledAt` to the store's now unless already set; false clears it. */
  readonly disabled?: boolean;
}

export interface UserSort {
  /** `name` orders by the folded name, `identifier` by the identifier itself. */
  readonly by: "identifier" | "name" | "createdAt";
  readonly direction: "ascending" | "descending";
}

export interface ListUsersRequest {
  /** 1 to 1000. */
  readonly limit: number;
  /** A tail this store returned as `next` for the same `search`, `disabled` and `sort`; one it cannot read is `cursorInvalid`. */
  readonly after?: string;
  /** Non-empty and folded: only users whose folded identifier or folded name contains it, as literal text. */
  readonly search?: string;
  /** True lists only disabled users, false only the others. */
  readonly disabled?: boolean;
  /**
   * Ties are broken by identifier in the same direction. Users without a name
   * come after every named one in both directions.
   */
  readonly sort: UserSort;
}

/** The management level: create, read, list, change, set a hash and delete. */
export interface UserStore extends UserLookup {
  /** The contract generation this store implements: `USER_STORE_ABI`. */
  abi(): string;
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
  /** A page in the requested order; `total` counts every user the filters match,
   *  whatever the page; `next` only when more of them follow. */
  listUsers(
    request: ListUsersRequest,
    ctx?: InvokeContext,
  ): Promise<
    | { outcome: "page"; users: readonly StoredUser[]; total: number | bigint; next?: string }
    | { outcome: "cursorInvalid" }
  >;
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

/** Recognised by shape, never by class: a store may live in another repository. */
export function isUserLookup(value: unknown): value is UserLookup {
  return hasMethods(value, ["findUser"]);
}

const STORE_METHODS = [
  "findUser",
  "replacePasswordHash",
  "createUser",
  "getUser",
  "listUsers",
  "updateUser",
  "setPasswordHash",
  "deleteUser",
];

export function isUserStore(value: unknown): value is UserStore {
  return hasMethods(value, STORE_METHODS) && answeredAbi(value as object) === USER_STORE_ABI;
}

/**
 * The one reader of a user store at a reference slot. A value lacking a method is
 * the reference's refusal; a method-complete store answering another contract
 * generation, or none, is `ERR_IDENTITY_STORE_ABI_UNSUPPORTED`.
 */
export function resolveUserStore(
  ctx: Pick<ResourceContext, "resolveRef">,
  value: unknown,
  describe: () => string,
): UserStore {
  return resolveContractStore<UserStore>(ctx, value, describe, {
    methods: STORE_METHODS,
    abi: USER_STORE_ABI,
    kind: "Identity.UserStore",
    noun: "user store",
  });
}
