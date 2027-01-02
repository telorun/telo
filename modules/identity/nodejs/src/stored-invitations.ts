import { normalizeIdentifier } from "@telorun/auth";
import {
  integerInput,
  InvokeError,
  type CelTimestamp,
  type InvokeContext,
} from "@telorun/sdk";
import { isValidIdentifier } from "./identifier-validity.js";
import type {
  InvitationKey,
  InvitationSender,
  InvitationSort,
  InvitationStore,
  StoredInvitation,
} from "./invitation-contract.js";
import { cursorTail, encodeCursor } from "./list-cursor.js";
import { mintPublicId } from "./public-id.js";
import { foldForSearch, namePair } from "./search-fold.js";
import {
  readInvitationDeleted,
  readInvitationFound,
  readInvitationPage,
  readInvitationSaved,
  storeFailure,
} from "./store-answers.js";
import { ERR_IDENTITY_CURSOR_INVALID } from "./user-operation.js";

const DEFAULT_LIMIT = 100;

/** An invitation to keep, as the caller states it. */
export interface SentInvitation {
  /** The address as typed. */
  readonly email: string;
  /** Omitted, null or blank leaves a kept invitation's name. */
  readonly name?: string | null;
  readonly tokenDigest: string;
  readonly invitedBy: InvitationSender;
  readonly sentAt: CelTimestamp;
  readonly expiresAt: CelTimestamp;
  readonly keptUntil: CelTimestamp;
}

/** A listing as the caller states it; every member but `at` may be omitted or null. */
export interface InvitationListing {
  /** 1 to 1000; 100 when omitted. */
  readonly limit?: number | bigint | null;
  /** The `next` of the previous page. */
  readonly cursor?: string | null;
  readonly search?: string | null;
  readonly expired?: boolean | null;
  /** By `sentAt`, descending, when omitted; a direction omitted is ascending. */
  readonly sort?: { by: InvitationSort["by"]; direction?: InvitationSort["direction"] } | null;
  /** The instant expiry and retention are judged at. */
  readonly at: CelTimestamp;
}

/**
 * An invitation store as a module that owns a flow over it reads it: addresses
 * and names are taken as typed, absence is null, and every failure is one of
 * identity's codes. What it answers includes the link's digest, so it stays
 * inside that module.
 */
export class StoredInvitations {
  constructor(
    private readonly store: InvitationStore,
    /** The one realm every call is made for. */
    private readonly realm: string,
    private readonly describe: string,
  ) {}

  private async call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      throw storeFailure(this.describe, err, "invitation store");
    }
  }

  /** Keeps the one invitation of an address in the realm, replacing what an earlier sending wrote. */
  async save(request: SentInvitation, ctx?: InvokeContext): Promise<StoredInvitation> {
    const email = normalizeIdentifier(request.email);
    const { name, foldedName } = namePair(request.name);
    const { tokenDigest, invitedBy, sentAt, expiresAt, keptUntil } = request;
    const sent = {
      realm: this.realm,
      id: mintPublicId("inv"),
      email,
      foldedEmail: foldForSearch(email),
      ...(name === null ? {} : { name, foldedName: foldedName! }),
      tokenDigest,
      invitedBy,
      sentAt,
      expiresAt,
      keptUntil,
    };
    const answer = await this.call(() => this.store.saveInvitation(sent, ctx));
    return readInvitationSaved(this.describe, answer, { realm: this.realm, email, tokenDigest });
  }

  /** The invitation of an id, an address as typed or a link's digest; expired ones too. Null when there is none. */
  async find(key: InvitationKey, at: CelTimestamp, ctx?: InvokeContext): Promise<StoredInvitation | null> {
    let sought = key;
    if ("email" in key) {
      if (!isValidIdentifier(key.email)) return null;
      sought = { email: normalizeIdentifier(key.email) };
    }
    const scoped = { ...sought, realm: this.realm };
    const answer = await this.call(() => this.store.findInvitation(scoped, at, ctx));
    const read = readInvitationFound(this.describe, answer, scoped);
    return read.outcome === "found" ? read.invitation : null;
  }

  async list(
    listing: InvitationListing,
    ctx?: InvokeContext,
  ): Promise<{ invitations: readonly StoredInvitation[]; total: number; next: string | null }> {
    // A search of white space alone narrows nothing.
    const search = (listing.search == null ? "" : foldForSearch(listing.search)) || undefined;
    const expired = listing.expired ?? undefined;
    const sort: InvitationSort = listing.sort
      ? { by: listing.sort.by, direction: listing.sort.direction ?? "ascending" }
      : { by: "sentAt", direction: "descending" };
    const bound = [search ?? null, expired ?? null, sort.by, sort.direction];
    let after: string | undefined;
    if (listing.cursor != null) {
      after = cursorTail(bound, listing.cursor);
      if (after === undefined) throw this.cursorInvalid();
    }
    const request = {
      realm: this.realm,
      limit: listing.limit == null ? DEFAULT_LIMIT : (integerInput(listing.limit) ?? DEFAULT_LIMIT),
      sort,
      at: listing.at,
      ...(after === undefined ? {} : { after }),
      ...(search === undefined ? {} : { search }),
      ...(expired === undefined ? {} : { expired }),
    };
    const answer = await this.call(() => this.store.listInvitations(request, ctx));
    const page = readInvitationPage(this.describe, answer, { realm: this.realm });
    if (page.outcome === "cursorInvalid") throw this.cursorInvalid();
    return {
      invitations: page.invitations,
      total: page.total,
      next: page.next === undefined ? null : encodeCursor(bound, page.next),
    };
  }

  /** False when there was no invitation of that id. */
  async delete(id: string, ctx?: InvokeContext): Promise<boolean> {
    const answer = await this.call(() => this.store.deleteInvitation({ realm: this.realm, id }, ctx));
    return readInvitationDeleted(this.describe, answer) === "deleted";
  }

  private cursorInvalid(): InvokeError {
    return new InvokeError(
      ERR_IDENTITY_CURSOR_INVALID,
      `${this.describe}: the cursor was not returned by a listing of this store's invitations with the same search, filter and sort, or the store can no longer read it. Start again without a cursor.`,
    );
  }
}
