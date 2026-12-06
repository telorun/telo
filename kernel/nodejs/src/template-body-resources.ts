import { celMapFromEntries, isCelMap, OBSERVED_STATE_KEY, type IndexKey } from "@telorun/sdk";

/** Where a family's member stands: the family's name and the keys of its loops,
 *  outermost first. */
export interface FamilyPlace {
  readonly family: string;
  readonly keys: readonly IndexKey[];
}

type Level = Record<string, unknown>;

/**
 * The CEL `resources` record of one template instance: the defining module's
 * readings with the body's own entries layered over them at read time.
 *
 * Entries publish into an instance-own map, so a member's update costs one
 * write whatever the family's size, and two instances never share a map. A
 * family's members are gathered under the family's name as a map by element
 * key — `string` keys a plain object, `int` keys a CEL map — one level per loop;
 * a member's identity text is never a name here. Read as the module-level
 * record is read: a published reading is replaced wholesale, so what a read
 * returns is the latest publication.
 */
export class TemplateBodyResources {
  private readonly local: Level = Object.create(null);
  private places: ReadonlyMap<string, FamilyPlace> = new Map();
  /** Each declared family's members, by identity — none for an empty family. */
  private families = new Map<string, readonly string[]>();
  /** Per family, how many members have not published yet, and how many have no
   *  observed state in their latest reading. */
  private unread = new Map<string, number>();
  private unreported = new Map<string, number>();
  /** Bumped whenever a name is written at the record's top level, which is all a
   *  cached merge depends on beside its base: a family member's update lands
   *  inside a map already held. */
  private shape = 0;
  private cache: { base: unknown; shape: number; merged: Level } | undefined;
  private readonly produced = new WeakSet<object>();
  private override: unknown;
  private overridden = false;
  /** The latest reading of each entry, by its identity. */
  private readonly readings = new Map<string, Record<string, unknown>>();
  private readonly listeners: Array<(name: string) => void | Promise<void>> = [];

  /**
   * The families the instance's body declared — `families`, every one, a family
   * with no member included — and where each member stands. A family with no
   * member reads as an empty map from the start: no member will ever publish
   * into it.
   */
  declareFamilies(families: Iterable<string>, places: ReadonlyMap<string, FamilyPlace>): void {
    this.places = places;
    const members = new Map<string, string[]>();
    for (const family of families) members.set(family, []);
    for (const [name, place] of places) {
      const list = members.get(place.family);
      if (list) list.push(name);
      else members.set(place.family, [name]);
    }
    this.families = members;
    for (const [family, list] of members) {
      this.unread.set(family, list.length);
      this.unreported.set(family, list.length);
      if (list.length === 0 && this.local[family] === undefined) {
        this.local[family] = Object.create(null);
        this.shape++;
      }
    }
  }

  /** The identities of the members of the family `family`. */
  membersOf(family: string): string[] {
    return [...(this.families.get(family) ?? [])];
  }

  /** Call `listener` after each publication with the name a read of the
   *  entry uses — a member's family name. */
  observe(listener: (name: string) => void | Promise<void>): void {
    this.listeners.push(listener);
  }

  /** The body's own entries, as a record of their latest readings. */
  ownRecord(): Level {
    return { ...this.local };
  }

  /**
   * Whether the entry a read names has published — every member, for a family
   * — and, with `status`, whether each such reading carries observed state.
   */
  hasReading(name: string, status: boolean): boolean {
    if (this.families.has(name)) return ((status ? this.unreported : this.unread).get(name) ?? 0) === 0;
    const reading = this.readings.get(name);
    return reading !== undefined && (!status || reading[OBSERVED_STATE_KEY] !== undefined);
  }

  publish(name: string, reading: Record<string, unknown>): void | Promise<void> {
    this.record(name, reading);
    const family = this.places.get(name)?.family;
    if (family !== undefined) this.count(family, this.readings.get(name), reading);
    this.readings.set(name, reading);
    if (this.listeners.length === 0) return;
    const read = this.places.get(name)?.family ?? name;
    return Promise.all(this.listeners.map((listener) => listener(read))).then(() => undefined);
  }

  /** A family member's reading replaced `previous`: the family's counts of
   *  members unread and unreported, moved by what changed. */
  private count(family: string, previous: Record<string, unknown> | undefined, reading: Record<string, unknown>): void {
    if (previous === undefined) this.unread.set(family, (this.unread.get(family) ?? 0) - 1);
    const before = previous !== undefined && previous[OBSERVED_STATE_KEY] !== undefined;
    const after = reading[OBSERVED_STATE_KEY] !== undefined;
    if (before !== after) this.unreported.set(family, (this.unreported.get(family) ?? 0) + (after ? -1 : 1));
  }

  private record(name: string, reading: Record<string, unknown>): void {
    const place = this.places.get(name);
    if (!place) {
      this.local[name] = reading;
      this.shape++;
      return;
    }
    let level: Level | undefined = this.local[place.family] as Level | undefined;
    if (level === undefined) {
      level = this.newLevel(place.keys[0]!);
      this.local[place.family] = level;
      this.shape++;
    }
    for (let depth = 0; depth < place.keys.length - 1; depth++) {
      let next = this.read(level, place.keys[depth]!) as Level | undefined;
      if (next === undefined) {
        next = this.newLevel(place.keys[depth + 1]!);
        this.write(level, place.keys[depth]!, next);
      }
      level = next;
    }
    this.write(level, place.keys[place.keys.length - 1]!, reading);
  }

  /** The record a read sees: `base` with the body's entries over it. */
  merged(base: unknown): Level {
    const cached = this.cache;
    if (cached && cached.base === base && cached.shape === this.shape) return cached.merged;
    const merged: Level = { ...((base as Level | undefined) ?? {}), ...this.local };
    this.produced.add(merged);
    this.cache = { base, shape: this.shape, merged };
    return merged;
  }

  /**
   * The `resources` property of the instance's CEL context, as one accessor.
   * A site that binds its own `resources` (a scope run inside the body) assigns
   * it for the length of an evaluation and restores what it read: restoring a
   * record this property produced lifts the assignment, so the property stays
   * live.
   */
  descriptor(base: () => unknown): PropertyDescriptor {
    return {
      enumerable: true,
      configurable: true,
      get: () => (this.overridden ? this.override : this.merged(base())),
      set: (value: unknown) => {
        if (typeof value === "object" && value !== null && this.produced.has(value)) {
          this.overridden = false;
          this.override = undefined;
          return;
        }
        this.overridden = true;
        this.override = value;
      },
    };
  }

  private newLevel(key: IndexKey): Level {
    return typeof key === "string" ? Object.create(null) : (celMapFromEntries([]) as unknown as Level);
  }

  private read(level: Level, key: IndexKey): unknown {
    if (isCelMap(level)) {
      return (level.entries as ReadonlyMap<bigint, { value: unknown }>).get(BigInt(key as number))?.value;
    }
    return level[key as string];
  }

  private write(level: Level, key: IndexKey, value: unknown): void {
    if (isCelMap(level)) {
      const k = BigInt(key as number);
      (level.entries as Map<bigint, { key: bigint; value: unknown }>).set(k, { key: k, value });
      return;
    }
    level[key as string] = value;
  }
}
