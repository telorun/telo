import { timestampNanos, type CelTimestamp, type ResourceInstance } from "@telorun/sdk";
import {
  INVITATION_STORE_ABI,
  type InvitationSort,
  type InvitationStore,
  type ListInvitationsRequest,
  type RealmInvitationKey,
  type SaveInvitationRequest,
  type StoredInvitation,
} from "./invitation-contract.js";
import { comparePositions, readTail, writeTail, type Position } from "./memory-listing.js";

interface Row extends StoredInvitation {
  foldedEmail: string;
  foldedName: string | null;
  keptUntil: CelTimestamp;
}

const record = ({ foldedEmail, foldedName, keptUntil, ...row }: Row): StoredInvitation => ({
  ...row,
  invitedBy: { ...row.invitedBy },
});

/** One record per realm and address. */
const addressKey = (realm: string, email: string): string => JSON.stringify([realm, email]);

/** Whether the instant `at` still has this row. */
const keptAt = (row: Row, at: CelTimestamp): boolean => timestampNanos(row.keptUntil) > timestampNanos(at);

function positionOf(row: Row, by: InvitationSort["by"]): Position {
  if (by === "name") return [row.foldedName, row.email];
  if (by === "sentAt") return [timestampNanos(row.sentAt), row.email];
  return [row.email, row.email];
}

/**
 * Identity.MemoryInvitationStore — invitations held on this instance: one process,
 * lost at exit, and each replica holds its own. A record past its `keptUntil` is
 * skipped by every read and replaced by the next save of its address in its realm.
 */
class MemoryInvitationStore implements InvitationStore, ResourceInstance {
  private readonly byId = new Map<string, Row>();
  private readonly byAddress = new Map<string, Row>();

  abi(): string {
    return INVITATION_STORE_ABI;
  }

  async saveInvitation(request: SaveInvitationRequest) {
    const { realm, id, email, foldedEmail, name, foldedName, tokenDigest, invitedBy, sentAt, expiresAt, keptUntil } = request;
    const held = this.byAddress.get(addressKey(realm, email));
    const kept = held && keptAt(held, sentAt) ? held : undefined;
    const row: Row = {
      realm,
      id: kept?.id ?? id,
      email,
      foldedEmail,
      name: name ?? kept?.name ?? null,
      foldedName: name === undefined ? (kept?.foldedName ?? null) : (foldedName ?? null),
      tokenDigest,
      invitedBy: { issuer: invitedBy.issuer, subject: invitedBy.subject },
      createdAt: kept?.createdAt ?? sentAt,
      sentAt,
      expiresAt,
      keptUntil,
    };
    if (held) this.byId.delete(held.id);
    this.byId.set(row.id, row);
    this.byAddress.set(addressKey(realm, email), row);
    return { outcome: "saved", invitation: record(row) } as const;
  }

  async findInvitation(key: RealmInvitationKey, at: CelTimestamp) {
    const row =
      "id" in key
        ? this.byId.get(key.id)
        : "email" in key
          ? this.byAddress.get(addressKey(key.realm, key.email))
          : [...this.byId.values()].find(
              (candidate) => candidate.realm === key.realm && candidate.tokenDigest === key.tokenDigest,
            );
    return row && row.realm === key.realm && keptAt(row, at)
      ? ({ outcome: "found", invitation: record(row) } as const)
      : ({ outcome: "absent" } as const);
  }

  async listInvitations(request: ListInvitationsRequest) {
    const { by, direction } = request.sort;
    const sign = direction === "ascending" ? 1 : -1;
    const after =
      request.after === undefined
        ? undefined
        : readTail(request.after, { nullable: by === "name", instant: by === "sentAt" });
    if (request.after !== undefined && after === undefined) return { outcome: "cursorInvalid" } as const;
    const at = timestampNanos(request.at);
    const matching = [...this.byId.values()]
      .filter(
        (row) =>
          row.realm === request.realm &&
          keptAt(row, request.at) &&
          (request.expired === undefined || timestampNanos(row.expiresAt) <= at === request.expired) &&
          (request.search === undefined ||
            row.foldedEmail.includes(request.search) ||
            (row.foldedName?.includes(request.search) ?? false)),
      )
      .sort((a, b) => comparePositions(positionOf(a, by), positionOf(b, by), sign));
    const rest =
      after === undefined ? matching : matching.filter((row) => comparePositions(positionOf(row, by), after, sign) > 0);
    const page = rest.slice(0, request.limit);
    return {
      outcome: "page",
      invitations: page.map(record),
      total: matching.length,
      ...(rest.length > page.length ? { next: writeTail(positionOf(page[page.length - 1]!, by)) } : {}),
    } as const;
  }

  async deleteInvitation({ realm, id }: { readonly realm: string; readonly id: string }) {
    const row = this.byId.get(id);
    if (!row || row.realm !== realm) return { outcome: "absent" } as const;
    this.byId.delete(id);
    this.byAddress.delete(addressKey(realm, row.email));
    return { outcome: "deleted" } as const;
  }

  snapshot(): Record<string, unknown> {
    return { invitations: this.byId.size };
  }
}

export async function create(): Promise<MemoryInvitationStore> {
  return new MemoryInvitationStore();
}

export function register(): void {}
