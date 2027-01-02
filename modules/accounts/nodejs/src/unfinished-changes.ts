import { createHash } from "node:crypto";
import type { KvStore } from "@telorun/kv-store";

/**
 * A note that a credential change began, kept until its sessions are ended too.
 * The two are writes in two stores, so a crash or an outage between them leaves
 * the old sessions alive; the note lets the same call, repeated, finish the job.
 */
export class UnfinishedChanges {
  constructor(
    private readonly store: KvStore,
    private readonly realm: string,
  ) {}

  private key(of: string): string {
    return `${this.realm}/unfinished/${createHash("sha256").update(of, "utf8").digest("base64url")}`;
  }

  async begin(of: string, note: unknown, ttlMs: number): Promise<void> {
    await this.store.putIfAbsent(this.key(of), note, ttlMs);
  }

  async find(of: string): Promise<unknown> {
    return (await this.store.get(this.key(of)))?.value ?? null;
  }

  async finish(of: string): Promise<void> {
    const found = await this.store.get(this.key(of));
    if (found) await this.store.compareAndDelete(this.key(of), found.version);
  }
}
