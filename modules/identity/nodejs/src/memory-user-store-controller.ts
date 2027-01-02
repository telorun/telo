import { timestampNanos, type CelTimestamp, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import {
  USER_STORE_ABI,
  type CreateUserRequest,
  type ListUsersRequest,
  type StoredUser,
  type UpdateUserRequest,
  type UserSort,
  type UserStore,
} from "./user-contract.js";
import { comparePositions, readTail, writeTail, type Position } from "./memory-listing.js";

interface Row {
  subject: string;
  identifier: string;
  foldedIdentifier: string;
  name: string | null;
  foldedName: string | null;
  emailVerifiedAt: CelTimestamp | null;
  passwordHash: string | null;
  claims: Record<string, unknown>;
  disabledAt: CelTimestamp | null;
  createdAt: CelTimestamp;
  updatedAt: CelTimestamp;
}

/** Index of the first element of `sorted` that is not below `value`; with `past`, not at or below it. */
function boundary(sorted: readonly string[], value: string, past: boolean): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const before = past ? sorted[mid]! <= value : sorted[mid]! < value;
    if (before) low = mid + 1;
    else high = mid;
  }
  return low;
}

const clone = ({ foldedIdentifier, foldedName, ...row }: Row): StoredUser => ({
  ...row,
  claims: structuredClone(row.claims),
});

function positionOf(row: Row, by: UserSort["by"]): Position {
  if (by === "name") return [row.foldedName, row.identifier];
  if (by === "createdAt") return [timestampNanos(row.createdAt), row.identifier];
  return [row.identifier, row.identifier];
}

/**
 * Identity.MemoryUserStore — users held on this instance: one process, lost at exit, and
 * each replica holds its own. Compares exact strings and never normalizes.
 */
class MemoryUserStore implements UserStore, ResourceInstance {
  private readonly bySubject = new Map<string, Row>();
  private readonly byIdentifierIndex = new Map<string, Row>();
  /** Every identifier in order, kept in step with `byIdentifierIndex`, so a page never sorts. */
  private readonly sortedIdentifiers: string[] = [];

  constructor(private readonly now: () => CelTimestamp) {}

  abi(): string {
    return USER_STORE_ABI;
  }

  private byIdentifier(identifier: string): Row | undefined {
    return this.byIdentifierIndex.get(identifier);
  }

  private index(row: Row): void {
    this.byIdentifierIndex.set(row.identifier, row);
    this.sortedIdentifiers.splice(boundary(this.sortedIdentifiers, row.identifier, false), 0, row.identifier);
  }

  private unindex(row: Row): void {
    this.byIdentifierIndex.delete(row.identifier);
    this.sortedIdentifiers.splice(boundary(this.sortedIdentifiers, row.identifier, false), 1);
  }

  async findUser(identifier: string) {
    const row = this.byIdentifier(identifier);
    if (!row) return { outcome: "absent" } as const;
    return {
      outcome: "found",
      user: { subject: row.subject, passwordHash: row.passwordHash, disabled: row.disabledAt !== null, claims: structuredClone(row.claims) },
    } as const;
  }

  async replacePasswordHash(subject: string, request: { readonly from: string; readonly to: string }) {
    const row = this.bySubject.get(subject);
    if (!row) return { outcome: "absent" } as const;
    if (row.passwordHash !== request.from) return { outcome: "changed" } as const;
    row.passwordHash = request.to;
    return { outcome: "replaced" } as const;
  }

  async createUser(request: CreateUserRequest) {
    if (this.byIdentifier(request.identifier)) return { outcome: "taken" } as const;
    const at = this.now();
    const row: Row = { ...request, claims: structuredClone(request.claims), disabledAt: null, createdAt: at, updatedAt: at };
    this.bySubject.set(row.subject, row);
    this.index(row);
    return { outcome: "created", user: clone(row) } as const;
  }

  async getUser(subject: string) {
    const row = this.bySubject.get(subject);
    return row ? ({ outcome: "found", user: clone(row) } as const) : ({ outcome: "absent" } as const);
  }

  async listUsers(request: ListUsersRequest) {
    const { by, direction } = request.sort;
    const sign = direction === "ascending" ? 1 : -1;
    const after = request.after === undefined ? undefined : readTail(request.after, { nullable: by === "name", instant: by === "createdAt" });
    if (request.after !== undefined && after === undefined) return { outcome: "cursorInvalid" } as const;
    const matching = this.sortedIdentifiers
      .map((identifier) => this.byIdentifierIndex.get(identifier)!)
      .filter(
        (row) =>
          (request.disabled === undefined || (row.disabledAt !== null) === request.disabled) &&
          (request.search === undefined ||
            row.foldedIdentifier.includes(request.search) ||
            (row.foldedName?.includes(request.search) ?? false)),
      );
    // Already in identifier order, so that sort needs none.
    if (by !== "identifier") matching.sort((a, b) => comparePositions(positionOf(a, by), positionOf(b, by), sign));
    else if (sign < 0) matching.reverse();
    const rest =
      after === undefined ? matching : matching.filter((row) => comparePositions(positionOf(row, by), after, sign) > 0);
    const page = rest.slice(0, request.limit);
    return {
      outcome: "page",
      users: page.map(clone),
      total: matching.length,
      ...(rest.length > page.length ? { next: writeTail(positionOf(page[page.length - 1]!, by)) } : {}),
    } as const;
  }

  async updateUser(request: UpdateUserRequest) {
    const row = this.bySubject.get(request.subject);
    if (!row) return { outcome: "absent" } as const;
    if (request.identifier !== undefined && request.identifier !== row.identifier && this.byIdentifier(request.identifier)) {
      return { outcome: "taken" } as const;
    }
    const at = this.now();
    if (request.identifier !== undefined && request.identifier !== row.identifier) {
      row.emailVerifiedAt = null;
      this.unindex(row);
      row.identifier = request.identifier;
      row.foldedIdentifier = request.foldedIdentifier!;
      this.index(row);
    }
    if (request.name !== undefined) {
      row.name = request.name;
      row.foldedName = request.foldedName ?? null;
    }
    if (request.emailVerifiedAt !== undefined) row.emailVerifiedAt = request.emailVerifiedAt;
    if (request.claims !== undefined) row.claims = structuredClone(request.claims);
    if (request.disabled === true && row.disabledAt === null) row.disabledAt = at;
    if (request.disabled === false) row.disabledAt = null;
    row.updatedAt = at;
    return { outcome: "updated", user: clone(row) } as const;
  }

  async setPasswordHash(subject: string, passwordHash: string | null) {
    const row = this.bySubject.get(subject);
    if (!row) return { outcome: "absent" } as const;
    row.passwordHash = passwordHash;
    row.updatedAt = this.now();
    return { outcome: "updated", user: clone(row) } as const;
  }

  async deleteUser(subject: string) {
    const row = this.bySubject.get(subject);
    if (!row) return { outcome: "absent" } as const;
    this.bySubject.delete(subject);
    this.unindex(row);
    return { outcome: "deleted" } as const;
  }

  snapshot(): Record<string, unknown> {
    return { users: this.bySubject.size };
  }
}

export async function create(resource: unknown, ctx: ResourceContext): Promise<MemoryUserStore> {
  return new MemoryUserStore(() => ctx.now());
}

export function register(): void {}
