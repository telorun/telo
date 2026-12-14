/**
 * A short key per distinct content, for the caches of one analysis keyed by
 * what they are built from.
 *
 * Hash-consed: an object's key stands for its keys, its children's keys and,
 * where a reader is given, the place it was written, and is memoized by
 * identity — so a shared node (a module's globals, which list every resource)
 * costs one lookup however large it is, and two values have one key exactly
 * when their content is equal. Values are read as immutable.
 *
 * Browser-safe.
 */
export class ContentKeys {
  /** Each object's key, by identity. */
  private readonly keys = new WeakMap<object, string>();
  /** Each composition — place, keys and children's keys — to its key. */
  private readonly interned = new Map<string, string>();
  private readonly places = new WeakMap<object, string>();
  private readonly identified = new WeakSet<object>();
  private readonly open = new Set<object>();
  private next = 0;

  constructor(
    /** Where a node was written, part of its content when given. */
    private readonly placeOf?: (node: object) => object | string | undefined,
  ) {}

  /** Key `value` by its identity from now on — never by its content. */
  identify(value: object): void {
    if (this.identified.has(value)) return;
    this.identified.add(value);
    this.keys.set(value, `@${this.next++}`);
  }

  identifies(value: unknown): boolean {
    return value !== null && typeof value === "object" && this.identified.has(value);
  }

  keyOf(value: unknown): string {
    if (value === undefined) return "u";
    if (typeof value === "bigint") return `n${value}`;
    if (typeof value === "function") return this.identityOf(value);
    if (value === null || typeof value !== "object") return String(JSON.stringify(value));
    const known = this.keys.get(value);
    if (known !== undefined) return known;
    // A value holding itself is keyed by its identity: equal content then has
    // two keys, which costs a second build and never a wrong one.
    if (this.open.has(value)) return `#${this.next++}`;
    this.open.add(value);
    let composition: string;
    if (Array.isArray(value)) {
      composition = `[${value.map((item) => this.keyOf(item)).join(",")}]`;
    } else if (value instanceof Uint8Array) {
      composition = `b${Array.from(value).join(".")}`;
    } else {
      const record = value as Record<string, unknown>;
      composition = `{${Object.keys(record)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${this.keyOf(record[key])}`)
        .join(",")}}`;
    }
    this.open.delete(value);
    if (this.placeOf) composition = `${this.placeKey(value)}${composition}`;
    let key = this.interned.get(composition);
    if (key === undefined) this.interned.set(composition, (key = `$${this.next++}`));
    this.keys.set(value, key);
    return key;
  }

  /** A function is keyed by its identity. */
  private identityOf(value: object): string {
    let key = this.keys.get(value);
    if (key === undefined) this.keys.set(value, (key = `#${this.next++}`));
    return key;
  }

  private placeKey(node: object): string {
    const place = this.placeOf!(node);
    if (place === undefined) return "";
    if (typeof place === "string") return `!${place}`;
    let key = this.places.get(place);
    if (key === undefined) this.places.set(place, (key = `@${this.next++}`));
    return key;
  }
}
