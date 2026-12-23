/**
 * Whom what a running resource reads and starts is recorded under: the
 * declaration it runs for, found once, as it is created, by walking outward from
 * the context creating it — a scope member's holder, a template body entry's
 * consumer, the resource that opened a child context, else the declaration
 * itself. One is made per creation, so what an instance does once it was
 * replaced or unwound is never taken for its replacement's.
 */
import type { InvokeContext } from "@telorun/sdk";
import { EmbeddedFiles } from "./embedded-files.js";
import { askingBuild, type BesideBuild } from "./beside-build.js";
import type { EvaluationContext } from "./evaluation-context.js";
import type { DispatchCaller } from "./failure-location.js";

export class Holder {
  /** Every start that reached the instance, one that found it started included. */
  reaches: readonly StartReach[] = [];
  private left = false;
  /** The files of its module it was handed, and everything that is part of it. */
  embedded: EmbeddedFiles | undefined;

  constructor(
    /** The node id of the declaration it runs for, in its module instance. */
    readonly id: string,
    /** Its node id where the analysis holds one instance of its module, which it
     *  names by no import path. */
    readonly plainId: string,
    /** The module context declaring it. */
    readonly module: EvaluationContext,
    readonly name: string,
    /** What it is part of: the resource whose scope, body or context it was made
     *  in, or the import of the library declaring it. Nothing for a declaration
     *  of the root module and of a shared library, which no one import owns. */
    readonly within: Holder | undefined,
    /** The build making it beside what runs. */
    readonly build: BesideBuild | undefined = askingBuild(),
  ) {}

  /** Its instance, and all it is part of, was neither replaced nor unwound. */
  get stands(): boolean {
    return !this.left && (this.within?.stands ?? true);
  }

  leave(): void {
    this.left = true;
  }

  /** Record what it is handed, for all it is part of in its module. */
  embeds(record: (files: EmbeddedFiles) => void): void {
    for (let at: Holder | undefined = this; at && at.module === this.module; at = at.within) record((at.embedded ??= new EmbeddedFiles()));
  }

  /** A start reached the instance; the same entry reaching it again is one reach. */
  reachedBy(reach: StartReach): void {
    this.reaches = [
      ...this.reaches.filter((known) => starterStands(known) && !(known.starter === reach.starter && known.entry === reach.entry)),
      reach,
    ];
  }
}

/** Who started an instance, and how to start another one in its place. */
export interface StartReach {
  /** The starting resource; the application itself when undefined. */
  readonly starter: Holder | undefined;
  /** The entry's place in the starter's `targets:`, where it is an entry. */
  readonly entry: number | undefined;
  /** The context that dispatched it, which is not always the one owning it. */
  readonly context: EvaluationContext;
  readonly kind: string;
  readonly name: string;
  readonly ctx: InvokeContext | undefined;
  readonly caller: DispatchCaller | undefined;
  readonly calledAt: string | undefined;
}

/** The application always stands: a change to its document restarts it whole. */
export function starterStands({ starter }: StartReach): boolean {
  return starter?.stands ?? true;
}

/** Where a boot makes the start `reach`: the entry's place beneath the place its
 *  starter was started at. */
export function placeOfStart({ starter, entry }: StartReach, seen: ReadonlySet<Holder> = new Set()): readonly number[] {
  const own = entry ?? Infinity;
  if (!starter) return [own];
  if (seen.has(starter)) return [Infinity];
  const before = new Set([...seen, starter]);
  const standing = starter.reaches.filter(starterStands);
  const places = (standing.length > 0 ? standing : starter.reaches).map((reach) => placeOfStart(reach, before)).sort(byPlace);
  return [...(places[0] ?? [Infinity]), own];
}

export function byPlace(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return a.length - b.length;
}

const holders = new WeakMap<object, Holder>();

export function bindHolder(instance: object, holder: Holder): void {
  holders.set(instance, holder);
}

/** Undefined for an instance the kernel did not create. */
export function holderOf(instance: object): Holder | undefined {
  return holders.get(instance);
}
