/**
 * Building replacements beside the resources they replace: what a build creates
 * under a name is seen by the build alone until it is adopted, and leaves
 * nothing behind when it is discarded. Whoever runs meanwhile goes on seeing
 * what runs.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ResourceInstance } from "@telorun/sdk";
import type { OutgoingGeneration } from "./outgoing-generation.js";
import { RuntimeReads } from "./runtime-reads.js";

const builds = new AsyncLocalStorage<BesideBuild>();

export class BesideBuild {
  /** What the replacements read of declarations as they are built. */
  readonly reads = new RuntimeReads();
  /** The running instance each replacement stands in for, by the replacement,
   *  while the build is open. */
  replaced: Pick<WeakMap<object, ResourceInstance>, "get" | "set"> = new WeakMap();
  private open = true;
  private readonly held: (() => Promise<void>)[] = [];
  private readonly settled: ((adopted: boolean) => void)[] = [];

  run<T>(body: () => T): T {
    return builds.run(this, body);
  }

  /** Whether it was neither adopted nor discarded yet. */
  get isOpen(): boolean {
    return this.open;
  }

  /** Whether the caller works for this build, while it is one. */
  get asking(): boolean {
    return this.open && builds.getStore() === this;
  }

  /** Hold an event until the build is adopted; nothing hears of a discarded one. */
  hold(event: () => Promise<void>): void {
    this.held.push(event);
  }

  onSettled(listener: (adopted: boolean) => void): void {
    this.settled.push(listener);
  }

  /** End the build, returning the events it held. What it made outlives it and
   *  names it, so it keeps nothing of what it replaced. */
  settle(adopted: boolean): (() => Promise<void>)[] {
    this.open = false;
    for (const listener of this.settled.splice(0)) listener(adopted);
    this.replaced = new WeakMap();
    const events = this.held.splice(0);
    return adopted ? events : [];
  }
}

/** The build the caller works for, if any. */
export function askingBuild(): BesideBuild | undefined {
  const build = builds.getStore();
  return build?.asking ? build : undefined;
}

/** Whom something opened beside what runs is for. */
export interface Asker {
  /** Whether the caller is it. */
  readonly asking: boolean;
}

/** A value something opened beside it reads another of until it closes, and
 *  which a generation it was replaced with goes on reading. */
export class BesideValue<V> {
  private beside: { readonly asker: Asker; readonly value: V } | undefined;
  private outgoing: { readonly generation: OutgoingGeneration; readonly value: V }[] = [];

  constructor(private standing: V) {}

  open(asker: Asker, value: V): void {
    this.beside = { asker, value };
  }

  /** End what was opened, its value taking over where `adopting` leaves. */
  close(adopting?: OutgoingGeneration): void {
    const beside = this.beside;
    this.beside = undefined;
    if (!beside || !adopting) return;
    const layer = { generation: adopting, value: this.standing };
    this.standing = beside.value;
    this.outgoing.push(layer);
    adopting.onEnded(() => {
      this.outgoing = this.outgoing.filter((each) => each !== layer);
    });
  }

  get(): V {
    if (this.beside?.asker.asking) return this.beside.value;
    if (this.outgoing.length === 0) return this.standing;
    const left = this.outgoing.find(({ generation }) => generation.asking);
    return left ? left.value : this.standing;
  }

  set(value: V): void {
    this.standing = value;
  }

  get running(): V {
    return this.standing;
  }
}

/** A by-name record in which a build keeps entries of its own until it settles,
 *  and a generation it replaced goes on finding the ones it left with. */
export class BesideRecord<V> extends Map<string, V> {
  private outgoing: { readonly generation: OutgoingGeneration; readonly entries: ReadonlyMap<string, V> }[] = [];
  private beside: { readonly build: BesideBuild; readonly names: ReadonlySet<string>; readonly entries: Map<string, V> } | undefined;

  /** Give `build` a layer of its own. `names` are what it builds, and what the
   *  new load leaves out: it never sees what runs under one. */
  open(build: BesideBuild, names: ReadonlySet<string>): void {
    this.beside = { build, names, entries: new Map() };
  }

  /** End the open layer. Adopted, its entries are what runs from here on, a name
   *  of the build it made nothing of holds nothing, and `adopting` keeps what
   *  they replace. */
  close(adopting?: OutgoingGeneration): void {
    if (!this.beside) return;
    const { names, entries } = this.beside;
    this.beside = undefined;
    if (!adopting) return;
    const left = new Map<string, V>();
    for (const name of new Set([...names, ...entries.keys()])) {
      if (super.has(name)) left.set(name, super.get(name)!);
      if (entries.has(name)) super.set(name, entries.get(name)!);
      else super.delete(name);
    }
    if (left.size === 0) return;
    const layer = { generation: adopting, entries: left };
    this.outgoing.push(layer);
    adopting.onEnded(() => {
      this.outgoing = this.outgoing.filter((each) => each !== layer);
    });
  }

  /** The open build's own entries. */
  openEntries(): ReadonlyMap<string, V> {
    return this.beside?.entries ?? new Map();
  }

  private get layer() {
    return this.beside?.build.asking ? this.beside : undefined;
  }

  /** What the caller's generation left with, where it is an outgoing one. */
  private leftWith(name: string): ReadonlyMap<string, V> | undefined {
    if (this.outgoing.length === 0) return undefined;
    return this.outgoing.find(({ generation, entries }) => entries.has(name) && generation.asking)?.entries;
  }

  override get(name: string): V | undefined {
    const layer = this.layer;
    if (!layer) return (this.leftWith(name) ?? this.standing).get(name);
    return layer.entries.has(name) || layer.names.has(name) ? layer.entries.get(name) : super.get(name);
  }

  override has(name: string): boolean {
    const layer = this.layer;
    if (!layer) return super.has(name) || this.leftWith(name) !== undefined;
    return layer.entries.has(name) || (!layer.names.has(name) && super.has(name));
  }

  override set(name: string, value: V): this {
    const layer = this.layer;
    if (!layer) return super.set(name, value);
    layer.entries.set(name, value);
    return this;
  }

  override delete(name: string): boolean {
    const layer = this.layer;
    return layer ? layer.entries.delete(name) : super.delete(name);
  }

  /** What runs under `name`, whoever asks. */
  running(name: string): V | undefined {
    return super.get(name);
  }

  /** What `name` means now: to the open build what it made of it, to anyone else
   *  what runs. */
  current(name: string): V | undefined {
    return this.layer ? this.get(name) : super.get(name);
  }

  private readonly standing = { get: (name: string) => super.get(name) };
}
