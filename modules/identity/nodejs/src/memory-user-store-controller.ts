import { type CelTimestamp, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import type { CreateUserRequest, ListUsersRequest, StoredUser, UpdateUserRequest, UserStore } from "./user-contract.js";

interface Row {
  subject: string;
  identifier: string;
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

const clone = (row: Row): StoredUser => ({ ...row, claims: structuredClone(row.claims) });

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
    const start = request.after === undefined ? 0 : boundary(this.sortedIdentifiers, request.after, true);
    const end = Math.min(start + request.limit, this.sortedIdentifiers.length);
    const page = this.sortedIdentifiers.slice(start, end).map((identifier) => this.byIdentifierIndex.get(identifier)!);
    return {
      outcome: "page",
      users: page.map(clone),
      ...(end < this.sortedIdentifiers.length ? { next: page[page.length - 1]!.identifier } : {}),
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
      this.unindex(row);
      row.identifier = request.identifier;
      this.index(row);
    }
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
