import { createHash, randomBytes } from "node:crypto";
import type { Actor } from "@telorun/authz";
import type { InvitationKey, InvitationListing, StoredInvitation, StoredInvitations } from "@telorun/identity";
import {
  celTimestampFromMillis,
  isCelTimestamp,
  timestampMillis,
  timestampNanos,
  type CelTimestamp,
  type InvokeContext,
} from "@telorun/sdk";
import type { ExclusiveTurns } from "./exclusive-turns.js";

/** A pending invitation as the operations report one: the manifest's `Accounts.Invitation`. */
export interface Invitation {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  /** Whoever sent it last. */
  readonly invitedBy: Actor;
  readonly createdAt: CelTimestamp;
  readonly sentAt: CelTimestamp;
  readonly expiresAt: CelTimestamp;
  readonly expired: boolean;
}

const SECRET_BYTES = 32;
/** How long an expired invitation is still listed, for its sender to send it again. */
const KEPT_AFTER_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("base64url");

function instant(millis: number): CelTimestamp {
  const value = celTimestampFromMillis(millis);
  if (!isCelTimestamp(value)) throw new RangeError(`${millis} is not an instant a timestamp can hold`);
  return value;
}

/** What is reported of a record: never the digest of its link. */
function reported({ id, email, name, invitedBy, createdAt, sentAt, expiresAt }: StoredInvitation, at: CelTimestamp): Invitation {
  const expired = timestampNanos(expiresAt) <= timestampNanos(at);
  return { id, email, name, invitedBy, createdAt, sentAt, expiresAt, expired };
}

/** The people a realm has invited who are no users yet, one invitation per address, and the links that accept them. */
export class Invitations {
  constructor(
    private readonly store: StoredInvitations,
    private readonly realm: string,
    private readonly baseUrl: string,
    private readonly expiresInMs: number,
    private readonly turns: ExclusiveTurns,
    private readonly now: () => CelTimestamp,
  ) {}

  /**
   * Runs `work` while nobody else sends, accepts or revokes the address's
   * invitation. `work` answers null once `stillOurs` is false, and then runs
   * again in a new turn.
   */
  async inTurn<T>(email: string, work: (stillOurs: () => Promise<boolean>) => Promise<T | null>, invokeCtx?: InvokeContext): Promise<T> {
    for (;;) {
      const answer = await this.turns.take(`invitation/${sha256(email)}`, work, invokeCtx);
      if (answer !== null) return answer;
    }
  }

  /** Keeps the address's one invitation under a new link, which ends the earlier one. */
  async save(
    sent: { readonly email: string; readonly name: string | null | undefined; readonly by: Actor },
    invokeCtx?: InvokeContext,
  ): Promise<{ readonly invitation: Invitation; readonly url: string }> {
    const secret = randomBytes(SECRET_BYTES).toString("base64url");
    const sentAt = this.now();
    const expiresAtMs = timestampMillis(sentAt) + this.expiresInMs;
    const stored = await this.store.save(
      {
        email: sent.email,
        name: sent.name,
        tokenDigest: this.digestOf(secret),
        invitedBy: sent.by,
        sentAt,
        expiresAt: instant(expiresAtMs),
        keptUntil: instant(expiresAtMs + KEPT_AFTER_EXPIRY_MS),
      },
      invokeCtx,
    );
    return { invitation: reported(stored, sentAt), url: `${this.baseUrl}/invitation/${secret}` };
  }

  async find(id: string, invokeCtx?: InvokeContext): Promise<Invitation | null> {
    return this.read({ id }, invokeCtx);
  }

  /** The invitation a link's secret accepts; null for one that is unknown, replaced or expired. */
  async opened(secret: string, invokeCtx?: InvokeContext): Promise<Invitation | null> {
    const invitation = await this.read({ tokenDigest: this.digestOf(secret) }, invokeCtx);
    return invitation?.expired ? null : invitation;
  }

  async list(
    listing: Omit<InvitationListing, "at">,
    invokeCtx?: InvokeContext,
  ): Promise<{ readonly invitations: readonly Invitation[]; readonly total: number; readonly next: string | null }> {
    const at = this.now();
    const { invitations, total, next } = await this.store.list({ ...listing, at }, invokeCtx);
    return { invitations: invitations.map((invitation) => reported(invitation, at)), total, next };
  }

  /** False when it was gone already. */
  async remove(id: string, invokeCtx?: InvokeContext): Promise<boolean> {
    return this.store.delete(id, invokeCtx);
  }

  /** Removes the address's invitation, if it has one. */
  async removeFor(email: string, invokeCtx?: InvokeContext): Promise<void> {
    const invitation = await this.read({ email }, invokeCtx);
    if (invitation !== null) await this.remove(invitation.id, invokeCtx);
  }

  private async read(key: InvitationKey, invokeCtx?: InvokeContext): Promise<Invitation | null> {
    const at = this.now();
    const stored = await this.store.find(key, at, invokeCtx);
    return stored === null ? null : reported(stored, at);
  }

  /** Covers the realm's name, so a link of one realm is unknown to every other. */
  private digestOf(secret: string): string {
    return sha256(`${this.realm}/invitation/${secret}`);
  }
}
