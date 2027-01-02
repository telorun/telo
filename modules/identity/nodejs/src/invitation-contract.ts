import type { CelTimestamp, InvokeContext, ResourceContext } from "@telorun/sdk";
import { resolveContractStore } from "./store-generation.js";

/** The contract generation this module reads; `abi()` of every invitation store answers it. */
export const INVITATION_STORE_ABI = "invitation_store-1";

/**
 * The invitation store interface (normative: `docs/invitation-store-contract.md`).
 *
 * A store holds the invitations of any number of realms, keeps at most one record
 * per realm and address, and answers OUTCOMES, never a
 * code. Every instant is the caller's: a store reads no clock to judge one.
 * Addresses arrive in normal form, folded texts and a search folded. A failure
 * of the storage itself is thrown as it arrives. Every method takes the calling
 * invocation's context last.
 */

/** Who sent an invitation, as the record keeps them. */
export interface InvitationSender {
  /** Null for the application's own principals. */
  readonly issuer: string | null;
  readonly subject: string;
}

/** An invitation as a store holds it. */
export interface StoredInvitation {
  /** The durable name of the set of accounts the invitation is to. */
  readonly realm: string;
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  /** A digest of the link's secret; the secret itself is never stored. */
  readonly tokenDigest: string;
  /** Whoever sent it last. */
  readonly invitedBy: InvitationSender;
  readonly createdAt: CelTimestamp;
  readonly sentAt: CelTimestamp;
  readonly expiresAt: CelTimestamp;
}

export interface SaveInvitationRequest {
  /** The durable name of the set of accounts the invitation is to. */
  readonly realm: string;
  /** The id of a new record; a record already kept for the address keeps its own. */
  readonly id: string;
  readonly email: string;
  /** `email` folded, for searching only; never answered. */
  readonly foldedEmail: string;
  /** Sent together with `foldedName`; omitted, a kept record's name stays. */
  readonly name?: string;
  readonly foldedName?: string;
  readonly tokenDigest: string;
  readonly invitedBy: InvitationSender;
  readonly sentAt: CelTimestamp;
  readonly expiresAt: CelTimestamp;
  /** From this instant the record is absent from every read. */
  readonly keptUntil: CelTimestamp;
}

export type InvitationKey = { readonly id: string } | { readonly email: string } | { readonly tokenDigest: string };

/** A key within one realm: a store answers no other realm's record. */
export type RealmInvitationKey = { readonly realm: string } & InvitationKey;

export interface InvitationSort {
  /** `name` orders by the folded name, `email` by the address itself. */
  readonly by: "email" | "name" | "sentAt";
  readonly direction: "ascending" | "descending";
}

export interface ListInvitationsRequest {
  /** The durable name of the set of accounts the invitation is to. */
  readonly realm: string;
  /** 1 to 1000. */
  readonly limit: number;
  /** Ties are broken by address in the same direction; invitations without a
   *  name come after every named one in both directions. */
  readonly sort: InvitationSort;
  /** A tail this store returned as `next` for the same `search`, `expired` and `sort`; one it cannot read is `cursorInvalid`. */
  readonly after?: string;
  /** Non-empty and folded: only invitations whose folded address or folded name contains it, as literal text. */
  readonly search?: string;
  /** True lists only those with `expiresAt <= at`, false only the others. */
  readonly expired?: boolean;
  readonly at: CelTimestamp;
}

export interface InvitationStore {
  /** The contract generation this store implements: `INVITATION_STORE_ABI`. */
  abi(): string;
  /**
   * One atomic write per realm and address. If the address has a record whose `keptUntil`
   * is after `sentAt`, its `id` and `createdAt` stay, the name pair stays unless
   * given and everything else is replaced; otherwise the request becomes a new
   * record with `createdAt = sentAt`.
   */
  saveInvitation(
    request: SaveInvitationRequest,
    ctx?: InvokeContext,
  ): Promise<{ outcome: "saved"; invitation: StoredInvitation }>;
  /** The record of that key, expired or not, unless `keptUntil <= at`. */
  findInvitation(
    key: RealmInvitationKey,
    at: CelTimestamp,
    ctx?: InvokeContext,
  ): Promise<{ outcome: "found"; invitation: StoredInvitation } | { outcome: "absent" }>;
  /** A page of the records with `keptUntil > at`; `total` counts every one the filters match. */
  listInvitations(
    request: ListInvitationsRequest,
    ctx?: InvokeContext,
  ): Promise<
    | { outcome: "page"; invitations: readonly StoredInvitation[]; total: number | bigint; next?: string }
    | { outcome: "cursorInvalid" }
  >;
  /** A record of another realm is `absent` and stays. */
  deleteInvitation(
    key: { readonly realm: string; readonly id: string },
    ctx?: InvokeContext,
  ): Promise<{ outcome: "deleted" } | { outcome: "absent" }>;
}

const STORE_METHODS = ["saveInvitation", "findInvitation", "listInvitations", "deleteInvitation"];

/** The one reader of an invitation store at a reference slot, as `resolveUserStore` is of a user store. */
export function resolveInvitationStore(
  ctx: Pick<ResourceContext, "resolveRef">,
  value: unknown,
  describe: () => string,
): InvitationStore {
  return resolveContractStore<InvitationStore>(ctx, value, describe, {
    methods: STORE_METHODS,
    abi: INVITATION_STORE_ABI,
    kind: "Identity.InvitationStore",
    noun: "invitation store",
  });
}
