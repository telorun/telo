import { normalizeIdentifier } from "@telorun/auth";
import type { InvokeContext } from "@telorun/sdk";
import { isValidIdentifier } from "./identifier-validity.js";
import { readFound, readLookedUp, readPasswordReplaced, readPasswordSet, storeFailure } from "./store-answers.js";
import type { LookedUpUser, StoredUser, UserStore } from "./user-contract.js";

/**
 * A user store as a module that owns a flow over it reads it: identifiers are
 * taken as typed, absence is null, and every failure is one of the operations'
 * own codes (`ERR_IDENTITY_STORE_UNAVAILABLE`, `ERR_IDENTITY_STORE_INCONSISTENT`).
 * It answers what the operations never report, the stored hash included, so what
 * it returns stays inside that module.
 */
export class StoredUsers {
  constructor(
    private readonly store: UserStore,
    private readonly describe: string,
  ) {}

  private async call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      throw storeFailure(this.describe, err);
    }
  }

  /** The user holding an identifier; null for one nobody holds or nobody can. */
  async find(identifier: string, ctx?: InvokeContext): Promise<LookedUpUser | null> {
    if (!isValidIdentifier(identifier)) return null;
    const answer = await this.call(() => this.store.findUser(normalizeIdentifier(identifier), ctx));
    const read = readLookedUp(this.describe, answer);
    return read.outcome === "found" ? read.user : null;
  }

  /** The user of a subject, or null. */
  async get(subject: string, ctx?: InvokeContext): Promise<StoredUser | null> {
    const answer = readFound(this.describe, await this.call(() => this.store.getUser(subject, ctx)), { subject });
    return answer.outcome === "found" ? answer.user : null;
  }

  /** Stores a hash made beforehand, so nothing slow stands between a check of the user and the write; null as the hash removes the password. Answers null when there is no such user. */
  async setPasswordHash(subject: string, passwordHash: string | null, ctx?: InvokeContext): Promise<StoredUser | null> {
    const answer = readPasswordSet(
      this.describe,
      await this.call(() => this.store.setPasswordHash(subject, passwordHash, ctx)),
      { subject },
    );
    return answer.outcome === "updated" ? answer.user : null;
  }

  /** Replaces the hash only while it is still `from`, in one write; false when it was not, or there is no such user. */
  async replacePasswordHash(subject: string, from: string, to: string, ctx?: InvokeContext): Promise<boolean> {
    const answer = await this.call(() => this.store.replacePasswordHash(subject, { from, to }, ctx));
    return readPasswordReplaced(this.describe, answer) === "replaced";
  }
}
