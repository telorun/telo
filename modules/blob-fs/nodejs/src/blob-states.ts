import type { Clock, Logger } from "@telorun/sdk";
import { mkdir, open, rename } from "node:fs/promises";
import path from "node:path";
import {
  committedFile,
  freshName,
  newState,
  nextDirectory,
  stateNamed,
  statesIn,
  type BlobPlace,
  type State,
} from "./blob-layout.js";
import {
  codeOf,
  exists,
  listing,
  momentary,
  removeDead,
  removeUnused,
  step,
  waitForTry,
} from "./filesystem-step.js";

/** What a filesystem answers when it cannot tell whether the call took place. */
const IN_DOUBT = ["EIO", "ESTALE", "ETIMEDOUT"];

/** A commit that may have taken place. Its files must stay. */
export class CommitInDoubt extends Error {}

/** One commit: the claim its writer alone uses, and what it would become. */
interface Bid {
  over: State | undefined;
  state: State;
  /** The state's own directory, once it is one of the blob's. */
  directory: string;
  claim: string;
  /** The one name every claim on what it replaces is renamed to. */
  target: string;
}

/**
 * Which state a blob is in (normative: `docs/store.md`). A blob is a chain of
 * states. A commit renames the writer's own directory, holding the new state's
 * name, onto the one name `next` in the state it replaces; the filesystem
 * refuses that once `next` is there, so comparing and committing are one step,
 * with no lock to take or to leave behind. The first state is placed the same
 * way, whole, as `states`.
 *
 * A state's name is never used again, and a state leaves whole: a writer paused
 * on it finds it replaced or gone, never open to another commit.
 */
export class BlobStates {
  constructor(
    private readonly trash: string,
    private readonly clock: Clock,
    private readonly log: Logger,
  ) {}

  /** The current state, or nothing when the blob has no head. */
  async find(place: BlobPlace): Promise<State | undefined> {
    let seen: string | undefined;
    for (let attempt = 0; ; ) {
      const names = await listing(this.clock, place.states);
      if (!names) return undefined;
      const current = await this.currentAmong(place.states, names);
      if (current) return current;
      // The chain moved on since the listing. Only one that stands still is broken.
      const listed = names.sort().join();
      if (listed !== seen) {
        seen = listed;
        attempt = 0;
      } else if (!(await waitForTry(this.clock, attempt++))) {
        throw new Error(`BlobFs.Store: '${place.states}' holds no current state.`);
      }
    }
  }

  /** The current state of a head a delete has moved, as one look finds it. */
  async findMoved(head: string): Promise<State | undefined> {
    const states = statesIn(head);
    return this.currentAmong(states, (await listing(this.clock, states)) ?? []);
  }

  private async currentAmong(states: string, names: string[]): Promise<State | undefined> {
    const replaced: string[] = [];
    for (const name of names) {
      const state = stateNamed(name);
      if (!state) continue;
      const directory = path.join(states, name);
      // In this order: a state found after the look was not retired at the look.
      const next = await listing(this.clock, nextDirectory(directory));
      if (next) replaced.push(...next);
      else if (await exists(this.clock, committedFile(directory))) return state;
    }
    // Its writer has not marked the current state yet, or never will.
    const followed = new Set<string>();
    for (const start of replaced) {
      for (let name: string | undefined = start; name !== undefined; ) {
        const state = stateNamed(name);
        if (!state || followed.has(name)) break;
        followed.add(name);
        const directory = path.join(states, name);
        const next: string[] | undefined = await listing(this.clock, nextDirectory(directory));
        if (!next && (await exists(this.clock, directory))) return state;
        name = next?.[0];
      }
    }
    return undefined;
  }

  /**
   * Makes the blob `what` in place of the state `over`, or as its first state:
   * false when another commit came first, or a delete. `check` runs between the
   * claim and the commit, and stops it by throwing.
   */
  async commit(
    place: BlobPlace,
    over: State | undefined,
    what: string,
    check: () => Promise<void> = async () => {},
  ): Promise<boolean> {
    const state = newState(what);
    const parent = over ? path.join(place.states, over.name) : place.head;
    const bid: Bid = {
      over,
      state,
      directory: path.join(place.states, state.name),
      claim: path.join(parent, freshName()),
      target: over ? nextDirectory(parent) : place.states,
    };
    let placed = false;
    try {
      if (await this.claim(place, bid)) {
        await check();
        placed = await this.place(place, bid);
      }
    } catch (err) {
      if (!(err instanceof CommitInDoubt)) await this.withdraw(bid);
      throw err;
    }
    if (placed) await this.settle(place, bid);
    else await this.withdraw(bid);
    return placed;
  }

  /** Makes the claim: false when what it is made in is gone. */
  private async claim(place: BlobPlace, { over, state, directory, claim }: Bid): Promise<boolean> {
    const make = (name: string, needs: string) => step(this.clock, () => mkdir(name), needs);
    if (over) {
      return (
        (await make(directory, place.states)) &&
        (await make(claim, path.dirname(claim))) &&
        (await this.createEmpty(path.join(claim, state.name), claim))
      );
    }
    // Recursive, so a head another writer made is fine.
    await step(this.clock, () => mkdir(place.head, { recursive: true }), path.dirname(place.head));
    const first = path.join(claim, state.name);
    return (
      (await make(claim, place.head)) &&
      (await make(first, claim)) &&
      (await this.createEmpty(committedFile(first), first))
    );
  }

  private createEmpty(file: string, needs: string): Promise<boolean> {
    return step(this.clock, async () => (await open(file, "a")).close(), needs);
  }

  /** The commit: true when it took place, false when another came first. */
  private async place(place: BlobPlace, bid: Bid): Promise<boolean> {
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(bid.claim, bid.target);
        return true;
      } catch (err) {
        let found: Awaited<ReturnType<BlobStates["readFailure"]>>;
        try {
          found = await this.readFailure(place, bid, codeOf(err));
        } catch (cause) {
          throw inDoubt(bid, err, cause);
        }
        if (found === "inDoubt") throw inDoubt(bid, err, err);
        if (found !== "notPlaced") return found === "placed";
        if (!momentary(err) || !(await waitForTry(this.clock, attempt))) throw err;
      }
    }
  }

  /** What a failed commit came to, read off the names, in this order. The code
   *  alone never says that another commit came first. */
  private async readFailure(
    place: BlobPlace,
    { over, state, directory, claim, target }: Bid,
    code: string,
  ): Promise<"placed" | "lost" | "notPlaced" | "inDoubt"> {
    const names = (await listing(this.clock, target)) ?? [];
    if (names.includes(state.name)) return "placed";
    if (await exists(this.clock, committedFile(directory))) return "placed";
    if (names.length > 0) return "lost";
    // Only this writer moves the claim.
    if (await exists(this.clock, claim)) return "notPlaced";
    if (over) {
      // A replaced state goes only once the one after it is marked or gone.
      if (await exists(this.clock, path.join(place.states, over.name))) return "inDoubt";
      if (await exists(this.clock, directory)) return "lost";
    }
    return IN_DOUBT.includes(code) ? "inDoubt" : "lost";
  }

  /** Clears up after a commit. All of it may fail: the new state is found through
   *  `next`, and what it replaced stays until a later commit settles. */
  private async settle(place: BlobPlace, { over, directory }: Bid): Promise<void> {
    // A first state comes marked, and replaced none.
    if (!over) return;
    await this.bestEffort(directory, async () => {
      await this.createEmpty(committedFile(directory), directory);
      await this.retire(place);
    });
  }

  /** Takes out every state that was replaced by one that is marked, or gone. */
  private async retire(place: BlobPlace): Promise<void> {
    const replaced = new Map<string, string>();
    for (const name of (await listing(this.clock, place.states)) ?? []) {
      const next = await listing(this.clock, nextDirectory(path.join(place.states, name)));
      if (next?.[0] !== undefined) replaced.set(name, next[0]);
    }
    for (let retired = true; retired; ) {
      retired = false;
      for (const [name, next] of replaced) {
        const successor = path.join(place.states, next);
        const found =
          (await exists(this.clock, committedFile(successor))) || !(await exists(this.clock, successor));
        if (!found) continue;
        replaced.delete(name);
        retired = true;
        await this.bestEffort(path.join(place.states, name), (entry) => this.moveOut(entry));
      }
    }
  }

  /** Removes the state directories made for a commit of `version` that can never come.
   *  Its claims stay: on Windows a writer may have one open inside its rename, and out
   *  of the head it could still become the blob. */
  async removeUnplaced(place: BlobPlace, version: string): Promise<void> {
    // One holding something was a state of the blob, and is left to retire.
    for (const name of (await listing(this.clock, place.states)) ?? []) {
      if (stateNamed(name)?.what === version) await removeUnused(this.clock, path.join(place.states, name));
    }
  }

  /** Takes back a claim that was not placed. What stays behind is inert. */
  private async withdraw({ directory, claim }: Bid): Promise<void> {
    await this.bestEffort(claim, (entry) => removeDead(this.clock, entry));
    await this.bestEffort(directory, (entry) => removeUnused(this.clock, entry));
  }

  /** Moves a dead directory whole out of its name, then empties it: true when it
   *  was this call that moved it. */
  async moveOut(entry: string, moved?: (directory: string) => Promise<void>): Promise<boolean> {
    const dead = path.join(this.trash, freshName());
    if (!(await step(this.clock, () => rename(entry, dead), entry))) return false;
    await moved?.(dead);
    await this.bestEffort(dead, (directory) => removeDead(this.clock, directory));
    return true;
  }

  /** Runs a removal the outcome does not rest on; a sweep or a later commit
   *  finishes what it could not. */
  async bestEffort(entry: string, run: (entry: string) => Promise<unknown>): Promise<void> {
    try {
      await run(entry);
    } catch (err) {
      this.log.warn("File left behind", { "file.path": entry }, { error: err });
    }
  }
}

function inDoubt({ target }: Bid, err: unknown, cause: unknown): CommitInDoubt {
  return new CommitInDoubt(
    `BlobFs.Store: whether '${target}' was written is not known — the rename that commits it failed ` +
      `(${(err as Error).message}), and what stands there does not say.`,
    { cause },
  );
}
