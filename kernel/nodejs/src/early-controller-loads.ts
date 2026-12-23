import type { Logger } from "@telorun/sdk";
import type { ControllerRegistry } from "./controller-registry.js";

/** How many controllers load ahead of the init loop at once. */
const EARLY_LOAD_LIMIT = 4;

/**
 * Loads the controllers of the kinds a load creates ahead of the init loop, at
 * most {@link EARLY_LOAD_LIMIT} at a time. A kind loads early once both are
 * known: a resource of it is declared, and its definition registered its
 * deferred controller under the same fingerprint. The init loop still takes
 * every controller itself, joining an early load or finding it done; a failure
 * is held for the loop's first take, which raises it and clears it, so the early
 * load is the first creation's attempt, never an extra one.
 */
export class EarlyControllerLoads {
  private readonly wanted = new Set<string>();
  private readonly queued: Array<{ kind: string; fingerprint: string }> = [];
  private readonly running = new Set<Promise<void>>();
  private closed = false;

  constructor(
    private readonly registry: () => ControllerRegistry,
    private readonly log: () => Logger,
  ) {}

  /** A resource of `kind` is created under the controller policy `fingerprint` names. */
  want(kind: string, fingerprint: string): void {
    if (this.closed) return;
    if (this.registry().hasLazyController(kind, fingerprint)) this.enqueue(kind, fingerprint);
    else this.wanted.add(keyOf(kind, fingerprint));
  }

  /** `kind`'s definition registered its deferred controller under `fingerprint`. */
  registered(kind: string, fingerprint: string): void {
    if (this.wanted.delete(keyOf(kind, fingerprint))) this.enqueue(kind, fingerprint);
  }

  /** Starts nothing more, and resolves once every early load in flight has settled. */
  async close(): Promise<void> {
    this.closed = true;
    this.wanted.clear();
    this.queued.length = 0;
    await Promise.all(this.running);
  }

  private enqueue(kind: string, fingerprint: string): void {
    if (this.closed) return;
    this.queued.push({ kind, fingerprint });
    // Never inside the caller: a definition finishes registering before its load starts.
    queueMicrotask(() => this.pump());
  }

  private pump(): void {
    while (!this.closed && this.running.size < EARLY_LOAD_LIMIT && this.queued.length > 0) {
      const { kind, fingerprint } = this.queued.shift()!;
      const load = this.registry().startLazyLoad(kind, fingerprint);
      if (!load) continue;
      // The loop's first take raises a failure; here it is only recorded, since
      // a kind the loop never reaches would not have been loaded at all.
      const settled: Promise<void> = load
        .catch((error) => this.log().debug("early controller load failed", { "telo.kind": kind }, { error }))
        .finally(() => {
          this.running.delete(settled);
          this.pump();
        });
      this.running.add(settled);
    }
  }
}

function keyOf(kind: string, fingerprint: string): string {
  return `${kind}\0${fingerprint}`;
}
