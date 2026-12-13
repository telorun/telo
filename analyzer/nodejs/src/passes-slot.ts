/**
 * `x-telo-ref` `passes` — what a `use: call` slot's call passes its target, by
 * input member: a Relative JSON Pointer from the slot's value (`2/shape`,
 * `1/feed/bin`), or `{ inputs: <JSON Pointer> }`, a member of the
 * inputs the declaring resource is itself called with, as its direct caller's
 * slot passes them.
 *
 * Two readers live here: the location grammar ({@link readPassesLocation}),
 * which the referrer-rule binding (`resolveInputs`) reads, and the refusals
 * ({@link passesProblems}) — `X_TELO_REF_INVALID_PASSES`, judged at a kind by
 * `telo check` and by both meta-controllers at registration
 * (`ERR_X_TELO_REF_INVALID_PASSES`). A location is walked as a rule's
 * `resolve:` pointer is (`rulePointerReaches`), so it may continue past a
 * reference slot into every kind the slot may hold; a typo at any segment is
 * refused rather than switching a rule off in silence.
 *
 * A slot written inside a named shape is judged in each kind embedding it: a
 * relative location climbs through the kind's schema and an `{ inputs: }`
 * location reads the kind's own input contract.
 *
 * Browser-safe: no Node built-ins.
 */
import { appendConcreteKey, concretePathOf, joinConcretePath, type ConcretePathKey } from "@telorun/sdk";
import { isJsonPointer } from "./ref-slot.js";
import { closedContractLacks, readInputContract } from "./holder-members.js";
import { resolveSchemaReference } from "./schema-reference.js";
import { rulePointerReaches, type KindSchemas, type RuleShapeLookup } from "./validate-resource-rules.js";

type Schema = Record<string, any>;

export const PASSES_CODE = "X_TELO_REF_INVALID_PASSES";

/** Where a call takes one input member. */
export type PassesLocation =
  /** `up` levels above the slot's value, then `pointer` (`""` for the value
   *  reached by climbing alone). */
  | { readonly kind: "relative"; readonly up: number; readonly pointer: string }
  /** A member of the inputs the declaring resource is called with. */
  | { readonly kind: "inputs"; readonly pointer: string };

const RELATIVE = /^(0|[1-9][0-9]*)((?:\/(?:[^/~]|~[01])*)*)$/;

const isSchema = (value: unknown): value is Schema => !!value && typeof value === "object" && !Array.isArray(value);

/** The location a `passes` entry names, or undefined for anything else. */
export function readPassesLocation(value: unknown): PassesLocation | undefined {
  if (typeof value === "string") {
    const match = RELATIVE.exec(value);
    if (!match) return undefined;
    return { kind: "relative", up: Number(match[1]), pointer: match[2] ?? "" };
  }
  if (isSchema(value) && Object.keys(value).length === 1 && isJsonPointer(value.inputs)) {
    return { kind: "inputs", pointer: value.inputs };
  }
  return undefined;
}

/** The text a location is quoted as. */
export function writtenPassesLocation(value: unknown): string {
  if (typeof value === "string") return value;
  if (isSchema(value) && typeof value.inputs === "string" && Object.keys(value).length === 1) return `{ inputs: ${value.inputs} }`;
  return JSON.stringify(value);
}

export interface PassesProblem {
  readonly code: typeof PASSES_CODE;
  /** Schema path of the `passes` entry in the kind document. */
  readonly path: string;
  readonly message: string;
}

/** What judging a kind's `passes` reads beyond its schema. */
export interface PassesReading {
  /** The module the kind's schema is written in. */
  readonly module: string | undefined;
  /** Named shapes, for a `$ref` on the way. */
  readonly shapes?: RuleShapeLookup;
  /** The schemas a reference slot's kind may hold; a relative location crossing
   *  a slot whose kinds are not read here is not judged past it. */
  readonly kindSchemas?: KindSchemas;
  /** The kind's own input contract, as its nearest declaration along `extends`
   *  writes it — undefined when it declares none. */
  readonly inputType: unknown;
  /** A slot kind's input contract along `extends`, as written — undefined when
   *  it declares none or the kind is not read here. */
  readonly slotInputType: (kind: string) => unknown;
  /** A slot kind as a message names it, quoted; `'<kind>'` as written without. */
  readonly quoteKind?: (kind: string) => string;
}

/** A schema node, the document its local references resolve in, the module
 *  that wrote it and its path in the kind (`inside` once a named shape is
 *  entered: the shape and the path within it). */
interface Place {
  readonly node: Schema;
  readonly root: Schema;
  readonly module: string | undefined;
}

interface Located {
  readonly at: string;
  readonly inside?: { readonly shape: string; readonly path: string };
}

const describe = (located: Located): string =>
  located.inside ? `${located.at}' (inside the named shape '${located.inside.shape}' at '${located.inside.path}')` : `${located.at}'`;

/**
 * Every refused `passes` entry of a kind's schema: a location that is
 * malformed, climbs above the kind document, or reaches nothing the kind's
 * schema declares; an `{ inputs: }` pointer naming nothing the kind's input
 * contract declares; a member key a slot kind's closed input contract does not
 * declare. `schema` is the kind's effective author schema, `name` names the
 * kind in each message.
 */
export function passesProblems(schema: unknown, name: string, reading: PassesReading, at = "schema"): PassesProblem[] {
  if (!isSchema(schema)) return [];
  const problems: PassesProblem[] = [];
  const seen = new Set<object>();
  const shapeLookup = (id: string) => reading.shapes?.(id, reading.module)?.schema;

  const judge = (annotation: Schema, annotationPath: string, located: Located, ancestors: readonly Place[]): void => {
    const passes = annotation.passes;
    if (passes === undefined) return;
    const passesPath = appendConcreteKey(appendConcreteKey(annotationPath, "x-telo-ref"), "passes");
    const refuse = (member: string | undefined, value: unknown, reason: string): void => {
      const quoted = member === undefined ? `passes: ${JSON.stringify(value)}` : `passes.${member}: ${writtenPassesLocation(value)}`;
      problems.push({
        code: PASSES_CODE,
        path: member === undefined ? passesPath : appendConcreteKey(passesPath, member),
        message: `${name}: x-telo-ref at '${describe(located)} declares '${quoted}', but ${reason}.`,
      });
    };
    if (!isSchema(passes)) {
      refuse(undefined, passes, "'passes' maps each input member the call passes to where it takes it from, as '{ shape: 2/shape }'");
      return;
    }
    const kinds = typeof annotation.kind === "string" ? [annotation.kind] : Array.isArray(annotation.kind) ? annotation.kind.filter((k: unknown): k is string => typeof k === "string") : [];
    for (const [member, value] of Object.entries(passes)) {
      for (const kind of kinds) {
        if (closedContractLacks(reading.slotInputType(kind), member, shapeLookup)) {
          refuse(member, value, `${reading.quoteKind?.(kind) ?? `'${kind}'`} takes a closed input contract declaring no member '${member}'`);
        }
      }
      const location = readPassesLocation(value);
      if (!location) {
        refuse(
          member,
          value,
          "it is neither a Relative JSON Pointer from the slot's value (as '2/shape') nor '{ inputs: <JSON Pointer> }' " +
            "naming a member of the inputs this kind is called with, so the member would be passed from nowhere",
        );
        continue;
      }
      if (location.kind === "relative") {
        const depth = ancestors.length - 1;
        if (location.up > depth) {
          refuse(
            member,
            value,
            `it climbs ${location.up} level${location.up === 1 ? "" : "s"} from the slot's value, which sits ` +
              `${depth} level${depth === 1 ? "" : "s"} below the kind document, so it names nothing a resource holds`,
          );
          continue;
        }
        const base = ancestors[depth - location.up]!;
        const reached = rulePointerReaches(base.node, location.pointer, reading.kindSchemas, { module: base.module, shapes: reading.shapes, root: base.root });
        if (reached === "absent") {
          refuse(
            member,
            value,
            `'${location.pointer}' names nothing the schema declares ${location.up} level${location.up === 1 ? "" : "s"} above ` +
              "the slot's value, so the call would pass nothing",
          );
        }
        continue;
      }
      const contract = readInputContract(reading.inputType, shapeLookup);
      if (reading.inputType === undefined || reading.inputType === null) {
        refuse(member, value, "this kind declares no 'inputType', so it is called with no inputs to pass on");
      } else if (contract && rulePointerReaches(contract.node, location.pointer, undefined, { module: reading.module, shapes: reading.shapes, root: contract.document }) === "absent") {
        refuse(member, value, `this kind's 'inputType' declares nothing at '${location.pointer}', so the call would pass nothing`);
      }
    }
  };

  const visit = (place: Place, path: string, located: Located, ancestors: readonly Place[]): void => {
    const { node } = place;
    if (seen.has(node)) return;
    seen.add(node);
    const here = [...ancestors.slice(0, -1), place];
    const annotation = node["x-telo-ref"];
    if (isSchema(annotation)) {
      judge(annotation, path, located, here);
      return;
    }
    const inner = (suffix: string): Located =>
      located.inside
        ? { at: located.at, inside: { shape: located.inside.shape, path: joinConcretePath(located.inside.path, suffix) } }
        : { at: joinConcretePath(path, suffix) };
    const child = (next: unknown, keys: readonly ConcretePathKey[]): void => {
      const suffix = concretePathOf(keys);
      if (isSchema(next)) visit({ ...place, node: next }, joinConcretePath(path, suffix), inner(suffix), [...here, { ...place, node: next }]);
    };
    if (typeof node.$ref === "string") {
      const target = resolveSchemaReference(node.$ref, place.root, (id) => reading.shapes?.(id, place.module)?.schema);
      if (target) {
        const local = node.$ref.startsWith("#");
        const shape = local ? undefined : reading.shapes?.(node.$ref.split("#")[0]!, place.module);
        const next: Place = { node: target.node, root: target.document, module: shape?.module ?? place.module };
        const entered: Located = local ? located : { at: located.at, inside: { shape: node.$ref, path: "" } };
        visit(next, path, entered, [...here.slice(0, -1), next]);
      }
    }
    if (isSchema(node.properties)) for (const [key, value] of Object.entries(node.properties)) child(value, ["properties", key]);
    if (isSchema(node.patternProperties)) for (const [key, value] of Object.entries(node.patternProperties)) child(value, ["patternProperties", key]);
    child(node.additionalProperties, ["additionalProperties"]);
    if (Array.isArray(node.items)) node.items.forEach((item: unknown, i: number) => child(item, ["items", i]));
    else child(node.items, ["items"]);
    for (const key of ["anyOf", "oneOf", "allOf"] as const) {
      if (!Array.isArray(node[key])) continue;
      node[key].forEach((branch: unknown, i: number) => {
        const suffix = concretePathOf([key, i]);
        if (isSchema(branch)) visit({ ...place, node: branch }, joinConcretePath(path, suffix), inner(suffix), [...here.slice(0, -1), { ...place, node: branch }]);
      });
    }
  };

  const root: Place = { node: schema, root: schema, module: reading.module };
  visit(root, at, { at }, [root]);
  return problems;
}
