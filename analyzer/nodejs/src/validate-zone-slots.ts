/**
 * Static validation of the execution-zone annotations themselves — the
 * strict half of the accessor split, mirroring `validate-ref-slots.ts`.
 *
 * `readProvidesZone` / `readRequiresZone` are deliberately lenient: they return
 * `undefined` for anything they cannot read. Without this pass that leniency is
 * silent in the worst possible direction, because the two annotations fail in
 * OPPOSITE ways:
 *
 *  - an unreadable **requires** annotation drops the requirement entirely, so a
 *    safety constraint the author wrote is never enforced — and the resource
 *    then throws `ERR_ZONE_REQUIRED` / `ERR_ZONE_ANNOTATION_MISSING` at
 *    dispatch. That is exactly the silent-non-enforcement `ZONE_PROVIDER_UNRESOLVED`
 *    exists to prevent, reached by a different route.
 *  - an unreadable **provides** annotation drops the discharge, so the pass
 *    reports `ZONE_REQUIREMENT_UNSATISFIED` on manifests that are correct.
 *
 * A third shape is worse than either: a `key` the analyzer skips but the kernel
 * accepts (a pointer with no leading `/` — the kernel's walk splits on `/` and
 * drops empty segments, so it resolves) makes the two halves disagree about what
 * the manifest MEANS, which is the one outcome neither severity can express.
 *
 * Scoping follows `X_TELO_REF_UNRESOLVED`: reported only for definitions in the
 * entry's own modules — a published dependency's slot is not the consumer's to
 * fix.
 *
 * Browser-safe: no Node built-ins.
 */
import { appendConcreteKey } from "@telorun/sdk";
import { ZONE_ATTRIBUTES, zoneAttributeNames, type ResourceManifest } from "@telorun/sdk";
import { distance } from "./levenshtein.js";
import { isRefSlot } from "./ref-slot.js";

export interface ZoneSlotIssue {
  code: "ZONE_ANNOTATION_INVALID" | "ZONE_ATTRIBUTE_UNKNOWN" | "ZONE_ATTRIBUTE_INCOMPLETE";
  manifest: ResourceManifest;
  /** Schema path of the annotated slot. */
  path: string;
  message: string;
  /** The kernel refuses this one when the kind registers
   *  (`ERR_ZONE_ANNOTATION_INVALID`), so a dependency's is refused too. */
  refusedAtRegistration?: true;
}

const PROVIDES = "x-telo-provides-zone";
const REQUIRES = "x-telo-requires-zone";
const VIOLATES = "x-telo-violates-zone";
const ENLISTS = "x-telo-zone-enlists";

/** A self-relative JSON Pointer, the only correlation-key spelling both halves
 *  read identically. `""` (whole document) is meaningless as a key, so a
 *  pointer must name at least one segment. */
function isPointer(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && value.length > 1;
}

function describe(value: unknown): string {
  if (typeof value === "string") return `'${value}'`;
  if (Array.isArray(value)) return `a list`;
  if (value === null) return "null";
  return typeof value;
}

/** The closest declared attribute name within an edit-distance threshold, or
 *  undefined. Mirrors `suggestValueType`: case-sensitive, and silent on a tie,
 *  because a coin-flip suggestion is worse than none. */
function suggestAttribute(name: string): string | undefined {
  if (!name) return undefined;
  const threshold = Math.min(3, Math.floor(name.length / 3));
  if (threshold < 1) return undefined;
  let best: string | undefined;
  let bestDist = threshold + 1;
  let tied = false;
  for (const candidate of ZONE_ATTRIBUTES.keys()) {
    const d = distance(name, candidate);
    if (d < bestDist) {
      best = candidate;
      bestDist = d;
      tied = false;
    } else if (d === bestDist) {
      tied = true;
    }
  }
  return !best || bestDist > threshold || tied ? undefined : best;
}

/**
 * The attributes half of the object form.
 *
 * The composed `additionalProperties: false` schema would already reject an
 * unknown name; the dedicated code earns its place by NAMING the valid ones and
 * suggesting a spelling, instead of reporting a schema violation on a key the
 * author believed was real — the same standing `X_TELO_TYPE_UNKNOWN` has over
 * the value-type vocabulary it is modelled on.
 */
function checkAttributes(
  obj: Record<string, unknown>,
  definition: ResourceManifest,
  path: string,
  issues: ZoneSlotIssue[],
  annotation: string = PROVIDES,
): void {
  const declared = new Set<string>();

  for (const [name, value] of Object.entries(obj)) {
    if (name === "key") continue;
    const entry = ZONE_ATTRIBUTES.get(name);
    if (!entry) {
      const suggestion = suggestAttribute(name);
      issues.push({
        code: "ZONE_ATTRIBUTE_UNKNOWN",
        manifest: definition,
        path,
        message:
          `${annotation} at '${path}' declares '${name}', which is not a zone attribute. ` +
          (suggestion ? `Did you mean '${suggestion}'? ` : "") +
          `The vocabulary is closed: ${zoneAttributeNames().join(", ")}. An attribute ` +
          `states a property of everything executed inside this zone, and every reader ` +
          `of one is core — a name outside the set would be read by nothing.`,
      });
      continue;
    }
    // Each value is the REASON, and it is required by being the value itself
    // rather than a sibling of a boolean. That is also what makes a type check
    // possible at all: there is no `true` to accept, so `atomic: true` is caught
    // here rather than reading as a valid declaration with nothing to say.
    if (typeof value !== "string" || !value) {
      issues.push({
        code: "ZONE_ANNOTATION_INVALID",
        manifest: definition,
        path,
        message:
          `${annotation} at '${path}' declares '${name}' as ${describe(value)}. Every zone ` +
          `attribute's value is the author's REASON — a non-empty sentence, quoted verbatim ` +
          `by the diagnostics that enforce it (${entry.description}).`,
      });
      continue;
    }
    declared.add(name);
  }

  // The completeness rule is about what a region PROMISES: declaring `atomic`
  // without `noSuspend` is an incomplete promise. A VIOLATION is not a promise —
  // breaking one guarantee implies nothing about breaking another — so the rule
  // does not apply there.
  if (annotation !== PROVIDES) return;
  // `requires:` lives in the vocabulary entry rather than as a hardcoded pair of
  // names here, so the completeness rule sits beside the thing it constrains.
  for (const name of declared) {
    for (const dependency of ZONE_ATTRIBUTES.get(name)!.requires) {
      if (declared.has(dependency)) continue;
      issues.push({
        code: "ZONE_ATTRIBUTE_INCOMPLETE",
        manifest: definition,
        path,
        message:
          `${PROVIDES} at '${path}' declares '${name}' without '${dependency}', which it ` +
          `requires. ${ZONE_ATTRIBUTES.get(dependency)!.description} Declare it with its own ` +
          `reason — a generic message is exactly what the required reason exists to prevent.`,
      });
    }
  }
}

function checkProvides(
  raw: unknown,
  definition: ResourceManifest,
  path: string,
  issues: ZoneSlotIssue[],
): void {
  if (raw === true) return;
  if (isPointer(raw)) return;

  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    // `key` keeps the meaning it has in the scalar spelling; only its absence is
    // legitimate here (an uncorrelated zone that still declares attributes).
    if (obj.key !== undefined && !isPointer(obj.key)) {
      issues.push({
        code: "ZONE_ANNOTATION_INVALID",
        manifest: definition,
        path,
        message:
          `${PROVIDES} at '${path}' declares the correlation key ${describe(obj.key)}, which ` +
          `is not a self-relative JSON Pointer. Write '/connection'. A bare field name is ` +
          `read as a pointer by the runtime but skipped by the checker, so the two halves ` +
          `would disagree about what this manifest means.`,
      });
    }
    checkAttributes(obj, definition, path, issues);
    return;
  }

  issues.push({
    code: "ZONE_ANNOTATION_INVALID",
    manifest: definition,
    path,
    message:
      `${PROVIDES} at '${path}' is ${describe(raw)}. It takes 'true' (the zone is ` +
      `uncorrelated), a self-relative JSON Pointer naming this kind's own field ` +
      `whose resolved reference the zone carries as its correlation payload ` +
      `(e.g. '/connection'), or an object carrying that pointer as 'key' beside the ` +
      `zone attributes this region declares (${zoneAttributeNames().join(", ")}). It ` +
      `never names the zone — the zone a slot provides is always the declaring kind.`,
  });
}

function checkRequires(
  raw: unknown,
  definition: ResourceManifest,
  path: string,
  issues: ZoneSlotIssue[],
): void {
  const fail = (message: string): void => {
    issues.push({ code: "ZONE_ANNOTATION_INVALID", manifest: definition, path, message });
  };

  // Bare-string form: the zone kind, uncorrelated.
  if (typeof raw === "string") {
    if (!raw) fail(`${REQUIRES} at '${path}' is an empty string; name the providing kind.`);
    return;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    fail(
      `${REQUIRES} at '${path}' is ${describe(raw)}. It takes an alias-qualified kind name ` +
        `(e.g. 'Self.Transaction') or an object with 'zone' and/or 'attributes', an optional ` +
        `'key' and an optional 'reason'.`,
    );
    return;
  }

  const obj = raw as Record<string, unknown>;
  if (obj.zone !== undefined && (typeof obj.zone !== "string" || !obj.zone)) {
    fail(
      `${REQUIRES} at '${path}' declares 'zone' as ${describe(obj.zone)}. Name the providing ` +
        `kind with the same alias-qualified grammar 'extends' and 'x-telo-ref' use — ` +
        `'<Alias>.<Kind>', 'Self.<Kind>', or 'Telo.<Kind>'.`,
    );
  }
  // A requirement naming neither a kind nor a guarantee asks for nothing: it
  // would be silently unenforced, and the resource would throw at dispatch.
  if (obj.zone === undefined && (!Array.isArray(obj.attributes) || obj.attributes.length === 0)) {
    issues.push({
      code: "ZONE_ANNOTATION_INVALID",
      manifest: definition,
      path,
      refusedAtRegistration: true,
      message:
        `${REQUIRES} at '${path}' names neither a 'zone' nor any 'attributes'. Name the ` +
        `providing kind ('Self.<Kind>', '<Alias>.<Kind>'), or list the zone attributes any ` +
        `zone keyed on the target must declare (attributes: [atomic]).`,
    });
  }

  if (obj.key !== undefined) {
    const pointers = Array.isArray(obj.key) ? obj.key : [obj.key];
    if (Array.isArray(obj.key) && obj.key.length === 0) {
      fail(`${REQUIRES} at '${path}' declares an empty 'key' list; omit 'key' instead.`);
    }
    for (const pointer of pointers) {
      if (isPointer(pointer)) continue;
      fail(
        `${REQUIRES} at '${path}' declares the correlation key ${describe(pointer)}, which is ` +
          `not a self-relative JSON Pointer. Write '/connection' (or a list of pointers tried ` +
          `in order, first hit winning). A bare field name is read as a pointer by the runtime ` +
          `but skipped by the checker, so the two halves would disagree about what this ` +
          `manifest means.`,
      );
    }
  }

  if (obj.reason !== undefined && typeof obj.reason !== "string") {
    fail(`${REQUIRES} at '${path}' declares a non-string 'reason'.`);
  }

  // `attributes` is the GUARANTEE half — what the satisfying zone must declare,
  // as opposed to which kind it is. It is a list of NAMES with no reasons: the
  // reason belongs to whoever makes the promise, and a requirer restating it
  // would be a second sentence to keep in step with the one that is enforced.
  if (obj.attributes !== undefined) {
    if (!Array.isArray(obj.attributes) || obj.attributes.length === 0) {
      fail(
        `${REQUIRES} at '${path}' declares 'attributes' as ${describe(obj.attributes)}. It ` +
          `takes a non-empty list of zone attribute names; omit it to require the kind alone.`,
      );
    } else {
      for (const name of obj.attributes) {
        if (typeof name === "string" && ZONE_ATTRIBUTES.has(name)) continue;
        const suggestion = typeof name === "string" ? suggestAttribute(name) : undefined;
        issues.push({
          code: "ZONE_ATTRIBUTE_UNKNOWN",
          manifest: definition,
          path,
          message:
            `${REQUIRES} at '${path}' requires '${String(name)}', which is not a zone ` +
            `attribute. ` +
            (suggestion ? `Did you mean '${suggestion}'? ` : "") +
            `The vocabulary is closed: ${zoneAttributeNames().join(", ")}.`,
        });
      }
    }
  }

  for (const key of Object.keys(obj)) {
    if (key === "zone" || key === "key" || key === "reason" || key === "attributes") {
      continue;
    }
    fail(
      `${REQUIRES} at '${path}' declares an unknown property '${key}'. The object form takes ` +
        `'zone', 'key', 'reason' and 'attributes'.`,
    );
  }
}

/**
 * The third annotation: what this kind cannot honour.
 *
 * Only the object form, because a violation without a reason is exactly the
 * shape the vocabulary refuses everywhere else — the diagnostic that fires on it
 * prints the region's promise and this resource's rebuttal side by side, and one
 * of the two would otherwise be a generated sentence.
 */
function checkViolates(
  raw: unknown,
  definition: ResourceManifest,
  path: string,
  issues: ZoneSlotIssue[],
): void {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    issues.push({
      code: "ZONE_ANNOTATION_INVALID",
      manifest: definition,
      path,
      message:
        `${VIOLATES} at '${path}' is ${describe(raw)}. It takes a map of zone attribute ` +
        `names to the reason this kind cannot honour each — ` +
        `\`noSuspend: this waits for a delivery that may be days away\`.`,
    });
    return;
  }
  checkAttributes(raw as Record<string, unknown>, definition, path, issues, VIOLATES);
}

/**
 * The fourth annotation: what a kind enlists into a zone keyed on one of its
 * instances. Only at the schema root, as one self-relative pointer or a
 * non-empty list of them, each starting at one of the kind's reference
 * properties — the one hop the kernel crosses from the instance. The first-hop
 * check needs the kind's effective schema, so it is {@link zoneEnlistsHopIssues}.
 */
function checkEnlists(
  raw: unknown,
  definition: ResourceManifest,
  path: string,
  issues: ZoneSlotIssue[],
): void {
  const fail = (message: string): void => {
    issues.push({ code: "ZONE_ANNOTATION_INVALID", manifest: definition, path, message, refusedAtRegistration: true });
  };
  if (path !== "schema") {
    fail(
      `${ENLISTS} at '${path}' is not at the kind's schema root. It says what a zone keyed on ` +
        `an instance of the kind is also keyed on, so it belongs to the kind as a whole.`,
    );
    return;
  }
  const pointers = Array.isArray(raw) ? raw : [raw];
  if (Array.isArray(raw) && raw.length === 0) {
    fail(`${ENLISTS} at '${path}' is an empty list; omit it instead.`);
    return;
  }
  for (const pointer of pointers) {
    if (isPointer(pointer)) continue;
    fail(
      `${ENLISTS} at '${path}' declares ${describe(pointer)}, which is not a self-relative JSON ` +
        `Pointer. Write '/connection' (or a list of pointers), each starting at one of this ` +
        `kind's reference properties.`,
    );
  }
}

/**
 * The first hop of each `x-telo-zone-enlists` pointer, judged against the
 * kind's effective schema: it must name a reference property of the kind, since
 * a pointer that crosses nothing names no resource to key a zone on.
 */
export function zoneEnlistsHopIssues(
  definition: ResourceManifest,
  effectiveSchema: Record<string, unknown> | undefined,
): ZoneSlotIssue[] {
  const schema = (definition as Record<string, unknown>).schema as Record<string, unknown> | undefined;
  const raw = schema?.[ENLISTS];
  if (raw === undefined) return [];
  const properties = ((effectiveSchema ?? schema)?.properties ?? {}) as Record<string, Record<string, any>>;
  const issues: ZoneSlotIssue[] = [];
  for (const pointer of (Array.isArray(raw) ? raw : [raw]).filter(isPointer)) {
    const first = pointer.slice(1).split("/")[0]!.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Object.hasOwn(properties, first) && isRefSlot(properties[first])) continue;
    issues.push({
      code: "ZONE_ANNOTATION_INVALID",
      manifest: definition,
      path: "schema",
      refusedAtRegistration: true,
      message:
        `${ENLISTS} at 'schema' declares '${pointer}', whose first segment '${first}' is not a ` +
        `reference property of this kind. Each pointer starts at a property declaring ` +
        `'x-telo-ref' — the resource a zone keyed on an instance of this kind is also keyed on.`,
    });
  }
  return issues;
}

/** Walk a definition schema, reporting every zone annotation it cannot read.
 *  Pure-schema walk, so it needs a visited guard for cyclic `$defs`. */
function walkSchema(
  node: unknown,
  path: string,
  visited: Set<object>,
  definition: ResourceManifest,
  issues: ZoneSlotIssue[],
): void {
  if (!node || typeof node !== "object") return;
  if (visited.has(node as object)) return;
  visited.add(node as object);
  if (Array.isArray(node)) {
    node.forEach((item, i) => walkSchema(item, `${path}[${i}]`, visited, definition, issues));
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj[PROVIDES] !== undefined) checkProvides(obj[PROVIDES], definition, path, issues);
  if (obj[REQUIRES] !== undefined) checkRequires(obj[REQUIRES], definition, path, issues);
  if (obj[VIOLATES] !== undefined) checkViolates(obj[VIOLATES], definition, path, issues);
  if (obj[ENLISTS] !== undefined) checkEnlists(obj[ENLISTS], definition, path, issues);
  for (const [key, value] of Object.entries(obj)) {
    if (key === PROVIDES || key === REQUIRES || key === VIOLATES || key === ENLISTS) continue;
    if (key === "examples" || key === "default") continue;
    walkSchema(value, appendConcreteKey(path, key), visited, definition, issues);
  }
}

/** Schema-level zone-annotation checks over one definition/abstract manifest. */
export function validateZoneSlotDeclarations(definition: ResourceManifest): ZoneSlotIssue[] {
  const issues: ZoneSlotIssue[] = [];
  const schema = (definition as Record<string, unknown>).schema;
  if (!schema || typeof schema !== "object") return issues;
  walkSchema(schema, "schema", new Set(), definition, issues);
  return issues;
}
