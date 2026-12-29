/**
 * What the running resources of one kernel read of declarations beside what a
 * manifest says: the answers a controller asked for, and every declaration a
 * resource kept something derived from. The runtime half of the read ledger —
 * the analysis records the other (`@telorun/analyzer`, `LoadReads`) — with one
 * entry per holder, declaration and question, so it is bounded by the static
 * graph and never by stored documents or calls.
 *
 * Declarations are named by the analysis's node id.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { DeclarationCrossing } from "@telorun/analyzer";
import type { DeclarationKind, ReferenceContract } from "@telorun/sdk";
import type { Holder } from "./holder.js";
import type { CallerRecord } from "./prepared-declarations.js";

/** A contract a holder was answered, and how the same question is asked of
 *  another load. */
export interface ContractRead {
  readonly pointer: string;
  readonly target: string;
  readonly answer: ReferenceContract;
  /** The holder's declaration of record in another load, where it has one. */
  readonly callerIn: (crossing: DeclarationCrossing) => CallerRecord | undefined;
}

/** The kinds a holder was answered a document it stores may hold. */
export interface DeclarationKindsRead {
  /** The holder's own kind, whose module's names a document is read in. */
  readonly caller: string;
  readonly kind: string;
  readonly answer: readonly DeclarationKind[];
}

interface HolderRecord {
  /** The instance itself, whichever resource it opened a context for made the read. */
  readonly holder: Holder;
  /** By the caller and pointer asked. */
  readonly contracts: Map<string, ContractRead>;
  /** By the caller and kind asked. */
  readonly kinds: Map<string, DeclarationKindsRead>;
  /** Declarations read whole. */
  readonly declarations: Set<string>;
  /** Declarations something was derived from that nothing can derive again. */
  readonly reached: Set<string>;
}

export class RuntimeReads {
  private readonly holders = new Map<string, HolderRecord>();

  private of(reader: Holder): HolderRecord {
    const holder = instanceOf(reader);
    let record = this.holders.get(holder.id);
    // One of an instance that was discarded says nothing of the next.
    if (!record?.holder.stands) {
      this.holders.set(holder.id, (record = { holder, contracts: new Map(), kinds: new Map(), declarations: new Set(), reached: new Set() }));
    }
    return record;
  }

  /** `caller`, a declaration `holder` runs, was answered a contract. */
  addContract(holder: Holder, caller: string, read: ContractRead): void {
    this.of(holder).contracts.set(`${caller}\0${read.pointer}`, read);
  }

  /** `holder` was answered the kinds a document it stores may hold. */
  addKinds(holder: Holder, read: DeclarationKindsRead): void {
    this.of(holder).kinds.set(`${read.caller}\0${read.kind}`, read);
  }

  /** `holder` was handed the declaration `target`. */
  addDeclaration(holder: Holder, target: string): void {
    if (target !== holder.id) this.of(holder).declarations.add(target);
  }

  /** `holder` keeps something derived from `target`. */
  addReached(holder: Holder, target: string): void {
    if (target !== holder.id) this.of(holder).reached.add(target);
  }

  /** The holder is gone, and with it what it kept. */
  forget(holder: string): void {
    this.holders.delete(holder);
  }

  /** Take over what `other` recorded, which holds nothing from then on. */
  adopt(other: RuntimeReads): void {
    for (const { holder, contracts, kinds, declarations, reached } of other.holders.values()) {
      if (!holder.stands) continue;
      const own = this.of(holder);
      for (const [asked, read] of contracts) own.contracts.set(asked, read);
      for (const [asked, read] of kinds) own.kinds.set(asked, read);
      for (const target of declarations) own.declarations.add(target);
      for (const target of reached) own.reached.add(target);
    }
    other.holders.clear();
  }

  /** Forget every instance that is gone. */
  forgetGone(): void {
    for (const [id, { holder }] of this.holders) if (!holder.stands) this.holders.delete(id);
  }

  *entries(): Iterable<{
    readonly holder: Holder;
    readonly contracts: Iterable<ContractRead>;
    readonly kinds: Iterable<DeclarationKindsRead>;
    readonly declarations: ReadonlySet<string>;
    readonly reached: ReadonlySet<string>;
  }> {
    for (const { holder, contracts, kinds, declarations, reached } of this.holders.values()) {
      if (holder.stands) yield { holder, contracts: contracts.values(), kinds: kinds.values(), declarations, reached };
    }
  }
}

/** The holder of the instance `reader` is part of under one declaration: a
 *  resource of a context it opened goes long before what it read for it does. */
function instanceOf(reader: Holder): Holder {
  let holder = reader;
  while (holder.within?.id === holder.id) holder = holder.within;
  return holder;
}

/** What reads nothing at run time. */
export const NO_READS = new RuntimeReads();

/** A resource being created or initialized. */
export interface Building {
  readonly context: object;
  readonly name: string;
  readonly holder: Holder | undefined;
}

interface OpenBuilding extends Building {
  readonly within: OpenBuilding | undefined;
  /** False once it is built: what it left running is not building it. */
  open: boolean;
}

const building = new AsyncLocalStorage<OpenBuilding>();

/** `body`, which creates or initializes the resource `name` of `context`. */
export async function whileBuilding<T>(
  context: object,
  name: string,
  body: () => Promise<T>,
  holder?: Holder,
): Promise<T> {
  const entry: OpenBuilding = { context, name, holder, within: building.getStore(), open: true };
  try {
    return await building.run(entry, body);
  } finally {
    entry.open = false;
  }
}

/** The resource being built that the caller builds for, reading a name of
 *  `context`: the outermost of `context`'s own, else the outermost of all. */
export function builtFor(context: object): Building | undefined {
  let own: Building | undefined;
  let outermost: Building | undefined;
  for (let at = building.getStore(); at; at = at.within) {
    if (!at.open) continue;
    outermost = at;
    if (at.context === context) own = at;
  }
  return own ?? outermost;
}
