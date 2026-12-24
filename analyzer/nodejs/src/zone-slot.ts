/**
 * The single reader of the execution-zone annotations —
 * `x-telo-provides-zone`, `x-telo-requires-zone`, `x-telo-violates-zone` and
 * `x-telo-zone-enlists` (see
 * `kernel/specs/execution-zones.md`). The analyzer's zone projection, the
 * kernel's `withZone` / `requireZone`, and any editor surface all recognise a
 * zone slot here and nowhere else, the same one-accessor rule `ref-slot.ts`
 * established for `x-telo-ref`. Browser-safe: no Node built-ins.
 *
 * Accepted shapes:
 *
 *   x-telo-provides-zone: true            # uncorrelated — the zone is the kind
 *   x-telo-provides-zone: /connection     # correlation-key pointer (own field)
 *   x-telo-provides-zone:                 # correlation key + zone attributes
 *     key: /connection
 *     atomic: a rollback erases writes a journal recorded as done
 *     noSuspend: the transaction holds a connection a parked run would lose
 *
 *   x-telo-violates-zone:                 # what this kind cannot honour
 *     noSuspend: this waits for a delivery that may be days away
 *                                         # read as the union along `extends`
 *
 *   x-telo-requires-zone: Self.Transaction        # uncorrelated string form
 *   x-telo-requires-zone:                          # object form
 *     zone: Self.Transaction
 *     key: [/connection, /transaction/connection]  # ordered, first hit wins
 *     reason: the statement would execute outside any transaction
 *
 *   x-telo-requires-zone:                          # kindless: any zone keyed on
 *     key: /queue/connection                       # the target that declares
 *     attributes: [atomic]                         # every listed attribute
 *     reason: the message would commit without the work that sent it
 *
 *   x-telo-zone-enlists: /connection               # at a kind's schema root: a
 *                                                  # zone keyed on an instance is
 *                                                  # keyed on what this names too
 */

import { ZONE_ATTRIBUTES, type ResourceDefinition, type ZoneAttributes } from "@telorun/sdk";
import { ancestorChain, type DefResolver } from "./extends-resolution.js";
import {
  crossingPlace,
  placeAt,
  pointerReads,
  READS_IDENTITY,
  READS_SLOT_SCOPES,
  type ReadPlace,
  type ReadReporter,
} from "./read-place.js";

const PROVIDES = "x-telo-provides-zone";
const REQUIRES = "x-telo-requires-zone";
const VIOLATES = "x-telo-violates-zone";
const ENLISTS = "x-telo-zone-enlists";

/** A body slot that establishes the declaring kind's zone when dispatched
 *  through. The zone's identity is always the declaring kind — the annotation
 *  never names one, so provision-on-behalf-of is unrepresentable. */
export interface ProvidesZoneSlot {
  /** Self-relative JSON pointer to the declaring kind's own field whose resolved
   *  reference the zone carries as its correlation payload. Absent =
   *  uncorrelated (`true`). */
  key?: string;
  /** What this zone declares about everything executed inside it, keyed by the
   *  closed vocabulary's bare names with the author's REASON as each value (see
   *  `sdk/zone-attributes/`). Empty for the two scalar spellings, which say
   *  nothing about their contents.
   *
   *  Read here and interpreted nowhere in this file: an attribute's meaning is
   *  entirely its consumer's — the containment walk, the step engine's collapse
   *  rule, the parking kinds — exactly as `readRefSlot` hands back `use` without
   *  acting on it. */
  attributes: ZoneAttributes;
}

/** A field declaring that its resource must be reached through a zone. */
export interface RequiresZoneSlot {
  /** The providing kind, alias-qualified as authored (`Self.Transaction`,
   *  `<Alias>.<Kind>`) on a written document — canonical `<module>.<Kind>` on
   *  the registered copy, derived in the declaring scope. Absent = kindless:
   *  any zone keyed on the target whose slot declares every listed attribute. */
  zone?: string;
  /** Ordered self-relative JSON pointers tried in order, first hit winning; a
   *  pointer may traverse a `!ref` into the referenced resource's own field.
   *  Empty = uncorrelated. */
  key: string[];
  /** The runtime consequence, quoted after the path in diagnostics. */
  reason?: string;
  /**
   * Zone attributes the satisfying zone must DECLARE — what it must guarantee,
   * as opposed to which kind it is.
   *
   * The two are different questions and the kind test alone cannot answer the
   * second. A kind may extend the required abstract, and so satisfy every kind
   * check, while its body slot omits the attribute the requirer actually depends
   * on — a durable workflow whose body does not declare `replayed` is a zone the
   * durable checks never look inside, and a run parking there parks against
   * nothing. Naming the attribute is what makes the requirement say what it
   * means.
   *
   * Names come from the closed vocabulary (`sdk/zone-attributes/`), so the
   * analyzer reads its own words here and no module's kind is named.
   */
  attributes: string[];
}

/** A self-relative JSON Pointer — the only correlation-key spelling the
 *  analyzer and the kernel read identically. Applied to BOTH the scalar and the
 *  list form: the kernel's walk splits on `/` and drops empty segments, so a
 *  bare `connection` would resolve there while the checker skipped it, and the
 *  two halves would disagree about what the manifest means. `validate-zone-slots`
 *  reports what this rejects. */
function isPointer(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && value.length > 1;
}

/** Reads a schema node's provides-zone declaration, or undefined when it has
 *  none or the value is malformed (`validate-zone-slots` reports those). */
export function readProvidesZone(node: Record<string, any> | undefined): ProvidesZoneSlot | undefined {
  const raw = node?.[PROVIDES];
  if (raw === true) return { attributes: {} };
  if (isPointer(raw)) return { key: raw, attributes: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;

  const obj = raw as Record<string, unknown>;
  // A `key` that is present but unreadable makes the object form MEAN something
  // different to the two halves — the correlation the author wrote is dropped
  // here while the kernel's walk still resolves a bare name — so the whole
  // annotation is refused rather than read as uncorrelated. Absent `key` is the
  // legitimate uncorrelated case.
  if (obj.key !== undefined && !isPointer(obj.key)) return undefined;

  const attributes: Record<string, string> = {};
  for (const [name, value] of Object.entries(obj)) {
    if (name === "key") continue;
    // Unknown names and wrong-shaped values are reported by
    // `validate-zone-slots`; skipped here so a typo degrades to an attribute
    // this zone does not declare rather than to a consumer reading a name that
    // means nothing to it.
    if (!ZONE_ATTRIBUTES.has(name) || typeof value !== "string" || !value) continue;
    attributes[name] = value;
  }
  return { ...(isPointer(obj.key) ? { key: obj.key } : {}), attributes: attributes as ZoneAttributes };
}

/** The attributes the zone a slot provides declares, or an empty record when the
 *  node provides no zone. The shape every containment consumer wants, so none of
 *  them repeats the `readProvidesZone(...)?.attributes ?? {}` dance. */
export function providedZoneAttributes(node: Record<string, any> | undefined): ZoneAttributes {
  return readProvidesZone(node)?.attributes ?? {};
}

/** True when the node carries `x-telo-provides-zone` in any shape, valid or not
 *  — the recognition test validation needs before it judges the value. */
export function hasProvidesZone(node: Record<string, any> | undefined): boolean {
  return node?.[PROVIDES] !== undefined;
}

/** Reads a schema node's requires-zone declaration, or undefined when it has
 *  none or the value is malformed (`validate-zone-slots` reports those). */
export function readRequiresZone(node: Record<string, any> | undefined): RequiresZoneSlot | undefined {
  const raw = node?.[REQUIRES];
  if (typeof raw === "string" && raw) return { zone: raw, key: [], attributes: [] };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const zone = typeof obj.zone === "string" && obj.zone ? obj.zone : undefined;
  if (obj.zone !== undefined && zone === undefined) return undefined;
  // One filter for both spellings — see `isPointer`.
  const key = (Array.isArray(obj.key) ? obj.key : [obj.key]).filter(isPointer);
  // Unknown names are dropped here and reported by `validate-zone-slots`, the
  // lenient-reader / strict-validator split this file has throughout: a typo
  // degrades to a guarantee this requirement does not ask for, never to a
  // consumer matching against a name that means nothing.
  const attributes = (Array.isArray(obj.attributes) ? obj.attributes : []).filter(
    (a): a is string => typeof a === "string" && ZONE_ATTRIBUTES.has(a),
  );
  // A requirement naming neither a kind nor a guarantee asks for nothing.
  if (zone === undefined && attributes.length === 0) return undefined;
  const slot: RequiresZoneSlot = { ...(zone !== undefined ? { zone } : {}), key, attributes };
  if (typeof obj.reason === "string") slot.reason = obj.reason;
  return slot;
}

/**
 * What this kind CANNOT honour about a region it is placed inside.
 *
 * The third relation, and the one the other two cannot express. `provides`
 * declares what a region guarantees about its contents; `requires` declares what
 * a resource needs of the region around it. Neither says *this resource breaks
 * that guarantee* — and without it a zone attribute has a promise and no way to
 * name what falsifies it: `noSuspend` would be enforced only when a parking kind
 * happened to reach its runtime check, and a durable sleep would be
 * indistinguishable from a durable value, which needs the same journal and parks
 * nothing.
 *
 * Declared at the kind's SCHEMA ROOT, because it is a property of the kind
 * rather than of one of its slots — a kind that suspends suspends however it is
 * configured.
 *
 * Values are the author's REASON, exactly as on `provides`: a diagnostic prints
 * the region's promise and this resource's rebuttal side by side, and both are
 * their own authors' words.
 */
export function readViolatesZone(node: Record<string, any> | undefined): ZoneAttributes {
  const raw = node?.[VIOLATES];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    // Lenient, like every reader here: `validate-zone-slots` reports a typo, and
    // dropping it degrades to a violation nobody declared rather than to a
    // consumer matching a name that means nothing.
    if (!ZONE_ATTRIBUTES.has(name) || typeof value !== "string" || !value) continue;
    out[name] = value;
  }
  return out as ZoneAttributes;
}

/**
 * What instances of a kind cannot honour, read as the UNION along `extends`:
 * each attribute's nearest declared reason. An implementation carries its
 * abstract's mark, whichever form it extends in, and can never drop it.
 */
export function kindViolations(definition: ResourceDefinition | undefined, resolve: DefResolver): ZoneAttributes {
  const out: Record<string, string> = {};
  if (!definition) return out;
  for (const declarer of [definition, ...ancestorChain(definition, resolve)]) {
    for (const [name, reason] of Object.entries(readViolatesZone(declarer.schema as Record<string, any> | undefined))) {
      out[name] ??= reason;
    }
  }
  return out as ZoneAttributes;
}

/** True when the node carries `x-telo-violates-zone` in any shape, valid or not. */
export function hasViolatesZone(node: Record<string, any> | undefined): boolean {
  return node?.[VIOLATES] !== undefined;
}

/** True when the node carries `x-telo-requires-zone` in any shape. */
export function hasRequiresZone(node: Record<string, any> | undefined): boolean {
  return node?.[REQUIRES] !== undefined;
}

/**
 * The resources a kind ENLISTS into a zone keyed on one of its instances: a
 * schema-root `x-telo-zone-enlists`, one self-relative pointer or an ordered
 * list, each resolved from the instance where it was written, as a requirement
 * key is. A zone keyed on the instance is keyed on each resource a pointer
 * resolves to as well, so a store-generic module keys its zone on the store and
 * the store says which connection its work runs on. Malformed entries are
 * dropped here and reported by `validate-zone-slots`.
 */
export function readZoneEnlists(node: Record<string, any> | undefined): string[] {
  const raw = node?.[ENLISTS];
  return (Array.isArray(raw) ? raw : [raw]).filter(isPointer);
}

/** True when the node carries `x-telo-zone-enlists` in any shape, valid or not. */
export function hasZoneEnlists(node: Record<string, any> | undefined): boolean {
  return node?.[ENLISTS] !== undefined;
}

/**
 * `annotationHolder` with its requires-zone kind name mapped through `map`, in
 * whichever shape it is written — a copy, or the holder itself when nothing
 * maps: the derivation-side twin of {@link readRequiresZone}, mirroring
 * `withRefSlotKinds`. `map` returns `undefined` to keep the authored name, so a
 * diagnostic quotes it.
 */
export function withRequiresZoneKind<T extends Record<string, any>>(
  annotationHolder: T,
  map: (kind: string) => string | undefined,
): T {
  const raw = annotationHolder[REQUIRES];
  if (typeof raw === "string") {
    const next = map(raw);
    return next === undefined || next === raw ? annotationHolder : { ...annotationHolder, [REQUIRES]: next };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return annotationHolder;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.zone !== "string") return annotationHolder;
  const zone = map(obj.zone);
  return zone === undefined || zone === obj.zone ? annotationHolder : { ...annotationHolder, [REQUIRES]: { ...obj, zone } };
}

/** What `x-telo-provides-zone` reads: the correlation key it names on the
 *  resource — a zone is told apart by which declaration the key names, so by
 *  its identity. */
export const providesZoneReads: ReadReporter = ({ value }) => {
  const pointer = typeof value === "string" ? value : (value as { key?: unknown } | undefined)?.key;
  return typeof pointer === "string"
    ? [{ kind: "reference", keys: placeAt([], pointer), transitive: false, reads: READS_IDENTITY }]
    : [];
};

/** What `x-telo-zone-enlists` reads: each pointer, which may cross a
 *  reference — a zone keyed on the resource is told apart by what they name. */
export const zoneEnlistsReads: ReadReporter = ({ value }) =>
  (Array.isArray(value) ? value : [value])
    .filter((pointer): pointer is string => typeof pointer === "string")
    .map((pointer) => ({ kind: "reference", keys: crossingPlace(pointer), transitive: true, reads: pointerReads([pointer]) }));

/** What `x-telo-requires-zone` reads: whoever reaches the resource — in each,
 *  the scope at the slot reaching it, where the zone it runs in is provided —
 *  and each correlation pointer, which may cross a reference. */
export const requiresZoneReads: ReadReporter = ({ value }) => {
  const out: ReadPlace[] = [{ kind: "referrers", reads: READS_SLOT_SCOPES }];
  const keys = (value as { key?: unknown } | undefined)?.key;
  for (const pointer of Array.isArray(keys) ? keys : [keys]) {
    if (typeof pointer === "string") {
      out.push({ kind: "reference", keys: crossingPlace(pointer), transitive: true, reads: pointerReads([pointer]) });
    }
  }
  return out;
};
