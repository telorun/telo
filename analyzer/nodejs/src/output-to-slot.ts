/**
 * `x-telo-ref` `outputTo: { slot, member, from?, alsoReadBy? }` — a reference slot whose
 * target's output the declaring resource hands to the target of a sibling
 * slot, as one member of that target's input (a credential source feeding a
 * verifier its presentation); `from`, a JSON Pointer into the output, names
 * the value handed over when it is not the whole output (a response envelope's
 * `/items`); `alsoReadBy`, a JSON Pointer to a sibling field whose context types
 * a binding from this slot, says that field reads the output too, so while it
 * is written a target declaring no such member is accepted
 * (`holder-members.ts`).
 *
 * Two halves:
 *  - the annotation's own form ({@link outputToProblems}): a `{ slot, member,
 *    from?, alsoReadBy? }` whose pointer names a sibling reference slot other
 *    than itself, whose `from` is a JSON Pointer and whose `alsoReadBy` names a
 *    third sibling reading this slot — `X_TELO_REF_INVALID_OUTPUT_TO`, read
 *    by `telo check` at a kind's schema and a named shape's, the pointer
 *    followed through the named shapes on the way so each finding holds where
 *    its reading does, and by the kernel at registration
 *    (`ERR_X_TELO_REF_INVALID_OUTPUT_TO`). What a target's contract declares is
 *    never judged here: a slot may accept any kind;
 *  - the resource ({@link outputToComparison}): the value at `from` in the
 *    source's declared output, null removed (a source returning null presents
 *    nothing), fits that member of the target's resolved input contract — a
 *    pointer the output does not hold, or one it may lack where the target
 *    requires the member, included — `CONTRACT_INPUTS_MISMATCH`, at the
 *    source. Whether the target declares the member at all is the holder's
 *    member check (`CONTRACT_SLOT_INPUTS_UNDECLARED`, `holder-members.ts`).
 *
 * No kernel half at the resource: the kernel binds the target's input contract
 * at `create()`, so a value that does not fit is refused at dispatch
 * (`ERR_INPUT_INVALID`).
 *
 * Browser-safe: no Node built-ins.
 */
import { followSchemaReferences, type NamedShapeLookup } from "./schema-reference.js";
import { propertySchemas } from "./manifest-navigation.js";
import { CONTEXT_REF_FROM, refFromPaths } from "./context-ref-from.js";
import { isJsonPointer, isSiblingPointer, readOutputTo, readRefSlot, type RefOutputTo } from "./ref-slot.js";
import type { SchemaComparison } from "./schema-comparison.js";
import { safeRegExp } from "./value-schema-walk.js";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

export const OUTPUT_TO_CODE = "X_TELO_REF_INVALID_OUTPUT_TO";

export interface OutputToProblem {
  readonly code: typeof OUTPUT_TO_CODE;
  /** Schema path of the annotation, from `at`. */
  readonly path: string;
  readonly message: string;
}

/** A problem, the slot its message quotes, and where it holds. */
export interface HeldOutputToProblem<C> extends OutputToProblem {
  readonly slotPath: string;
  readonly held: C;
}

/**
 * What judging an `outputTo` reads of the schemas references name, each answer
 * with where it holds — the reading of every configuration at once, or of one.
 */
export interface OutputToReads<C> {
  /** The nodes following `segments` from `node`, written in `document`, ends
   *  at within `at`, references followed: undefined where the path names
   *  nothing. */
  follow(
    node: Schema,
    document: Schema,
    segments: readonly string[],
    at: C,
  ): readonly { readonly node: Schema | undefined; readonly held: C }[];
  /** Where every judgement starts. */
  readonly everywhere: C;
}

function pointerSegments(pointer: string): string[] {
  return pointer
    .slice(1)
    .split("/")
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** The schema `segments` name from the object schema `enclosing`, written in
 *  `document`, every reference on the way followed through `lookup`. */
function siblingAt(
  enclosing: Schema,
  segments: readonly string[],
  document: Schema,
  lookup: NamedShapeLookup | undefined,
): Schema | undefined {
  let at: { node: Schema; document: Schema | undefined } | undefined = { node: enclosing, document };
  for (const segment of segments) {
    if (!at) return undefined;
    const object = followSchemaReferences(at.node, at.document, lookup);
    const next: unknown = propertySchemas(object.node).find(([key]) => key === segment)?.[1];
    at = isSchema(next) ? { node: next, document: object.document } : undefined;
  }
  return at ? followSchemaReferences(at.node, at.document, lookup).node : undefined;
}

/** The reads of one configuration: every shape through `lookup`. */
function contentReads(lookup: NamedShapeLookup | undefined): OutputToReads<true> {
  return {
    everywhere: true,
    follow: (node, document, segments) => [{ node: siblingAt(node, segments, document, lookup), held: true }],
  };
}

/** The node and its `anyOf` / `oneOf` branches carrying an `x-telo-ref`, each
 *  with the schema path of its annotation. */
function carriers(node: Schema, path: string): { annotation: Schema; path: string }[] {
  const out: { annotation: Schema; path: string }[] = [];
  if (isSchema(node["x-telo-ref"])) out.push({ annotation: node["x-telo-ref"], path });
  for (const key of ["anyOf", "oneOf"] as const) {
    if (!Array.isArray(node[key])) continue;
    node[key].forEach((branch: unknown, i: number) => {
      if (isSchema(branch) && isSchema(branch["x-telo-ref"])) out.push({ annotation: branch["x-telo-ref"], path: `${path}.${key}[${i}]` });
    });
  }
  return out;
}

const written = (value: unknown): string => {
  const outputTo = readOutputTo(value);
  if (!outputTo) return JSON.stringify(value);
  const optional = (["from", "alsoReadBy"] as const).flatMap((key) => (outputTo[key] === undefined ? [] : [`, ${key}: ${outputTo[key]}`]));
  return `{ slot: ${outputTo.slot}, member: ${outputTo.member}${optional.join("")} }`;
};

/** What refuses an `outputTo` whose `slot` and `member` read but whose `from`
 *  or `alsoReadBy` is no JSON Pointer. */
function malformedPointer(value: unknown): string | undefined {
  if (!isSchema(value)) return undefined;
  const { from, alsoReadBy, ...rest } = value;
  if (readOutputTo(rest) === undefined) return undefined;
  if (from !== undefined && !isJsonPointer(from)) {
    return (
      `its 'from' ${JSON.stringify(from)} is no JSON Pointer into the source's output: write one ` +
      "as '/items', or leave 'from' out to hand over the whole output"
    );
  }
  if (alsoReadBy !== undefined && !isSiblingPointer(alsoReadBy)) {
    return (
      `its 'alsoReadBy' ${JSON.stringify(alsoReadBy)} is no JSON Pointer to a sibling field: write one ` +
      "as '/links', or leave 'alsoReadBy' out where no other field reads the output"
    );
  }
  return undefined;
}

const pointerToken = (key: string): string => `/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;

/** Whether `field`'s context types a binding from the sibling slot `key`. */
function readsSlot(field: Schema, key: string): boolean {
  const context = field["x-telo-context"];
  const bindings = isSchema(context) && isSchema(context.properties) ? Object.values(context.properties) : [];
  return bindings.some((binding) => isSchema(binding) && (refFromPaths(binding[CONTEXT_REF_FROM]) ?? []).some(([first]) => first === key));
}

/**
 * Every misdirected `outputTo` of one schema document: a value that is not
 * `{ slot, member }` with a JSON Pointer and a member name (or carries another
 * key), a pointer naming nothing in the object enclosing the slot, naming the
 * slot itself, or naming a field that is no reference slot; an `alsoReadBy`
 * naming nothing, the slot itself or the `slot` target, or a field whose
 * context types no binding from this slot. A field reached by
 * any `$ref` — a local pointer, a named shape or a pointer into one, through
 * `lookup` — is read as what it names. `name` names the document in each
 * message, `at` the schema's path in it.
 */
export function outputToProblems(schema: unknown, name: string, at = "schema", lookup?: NamedShapeLookup): OutputToProblem[] {
  return heldOutputToProblems(schema, name, at, contentReads(lookup)).map(({ code, path, message }) => ({ code, path, message }));
}

/** {@link outputToProblems}, each refusal with where it holds, the pointer
 *  read through `reads`. */
export function heldOutputToProblems<C>(schema: unknown, name: string, at: string, reads: OutputToReads<C>): HeldOutputToProblem<C>[] {
  if (!isSchema(schema)) return [];
  const document = schema;
  const problems: HeldOutputToProblem<C>[] = [];
  const seen = new Set<object>();

  const refuse = (slotPath: string, annotationPath: string, value: unknown, reason: string, held: C = reads.everywhere): void => {
    problems.push({
      code: OUTPUT_TO_CODE,
      path: `${annotationPath}.x-telo-ref.outputTo`,
      message: `${name}: x-telo-ref at '${slotPath}' declares 'outputTo: ${written(value)}', but ${reason}.`,
      slotPath,
      held,
    });
  };

  const judge = (enclosing: Schema, slot: Schema, key: string, slotPath: string): void => {
    for (const { annotation, path } of carriers(slot, slotPath)) {
      const value = annotation.outputTo;
      if (value === undefined) continue;
      const outputTo = readOutputTo(value);
      if (!outputTo) {
        refuse(
          slotPath,
          path,
          value,
          malformedPointer(value) ??
            "it must be '{ slot: <JSON Pointer to a sibling reference slot>, member: <input member>, from?: <JSON Pointer " +
              "into the output>, alsoReadBy?: <JSON Pointer to the sibling field reading the same output> }', as " +
              "'{ slot: /verifier, member: presentation }'; anything else reads as absent, so the output would feed nothing",
        );
        continue;
      }
      const extra = Object.keys(value as object).filter((each) => !["slot", "member", "from", "alsoReadBy"].includes(each));
      if (extra.length > 0) {
        refuse(
          slotPath,
          path,
          value,
          `it carries ${extra.map((each) => `'${each}'`).join(", ")}, and takes only 'slot', 'member', 'from' and 'alsoReadBy'`,
        );
        continue;
      }
      for (const { node: target, held } of reads.follow(enclosing, document, pointerSegments(outputTo.slot), reads.everywhere)) {
        if (!target) refuse(slotPath, path, value, `the object enclosing the slot declares nothing at '${outputTo.slot}'`, held);
        else if (target === slot) refuse(slotPath, path, value, `'${outputTo.slot}' names the slot itself`, held);
        else if (!readRefSlot(target)) refuse(slotPath, path, value, `'${outputTo.slot}' is not a reference slot, so nothing takes the output`, held);
      }
      judgeAlsoReadBy(enclosing, key, slotPath, path, value, outputTo);
    }
  };

  const judgeAlsoReadBy = (enclosing: Schema, key: string, slotPath: string, path: string, value: unknown, outputTo: RefOutputTo): void => {
    const pointer = outputTo.alsoReadBy;
    if (pointer === undefined) return;
    if (pointer === pointerToken(key)) return refuse(slotPath, path, value, `its 'alsoReadBy' '${pointer}' names the slot itself`);
    if (pointer === outputTo.slot) {
      return refuse(slotPath, path, value, `its 'alsoReadBy' '${pointer}' names the slot the output is handed to, which 'slot' already says`);
    }
    const segments = pointerSegments(pointer);
    // A context may stand beside the reference a field is, which following drops.
    if (segments.length === 1 && propertySchemas(enclosing).some(([name, field]) => name === segments[0] && isSchema(field) && readsSlot(field, key))) return;
    for (const { node: field, held } of reads.follow(enclosing, document, segments, reads.everywhere)) {
      if (!field) refuse(slotPath, path, value, `the object enclosing the slot declares nothing at its 'alsoReadBy' '${pointer}'`, held);
      else if (segments.length > 1 || !readsSlot(field, key)) {
        refuse(
          slotPath,
          path,
          value,
          `its 'alsoReadBy' '${pointer}' reads nothing of the output: no binding of its 'x-telo-context' has an ` +
            `'${CONTEXT_REF_FROM}' starting at '${key}'`,
          held,
        );
      }
    }
  };

  const visit = (node: unknown, path: string): void => {
    if (!isSchema(node) || seen.has(node)) return;
    seen.add(node);
    if (isSchema(node.properties)) {
      for (const [key, child] of Object.entries(node.properties as Schema)) {
        // The slot is judged where its annotation is written: a local pointer is
        // this document's own, a named shape's annotation its own check's.
        if (isSchema(child)) judge(node, followSchemaReferences(child, document, undefined).node, key, `${path}.properties.${key}`);
      }
    }
    for (const map of ["properties", "patternProperties", "$defs", "definitions"] as const) {
      if (!isSchema(node[map])) continue;
      for (const [key, child] of Object.entries(node[map] as Schema)) visit(child, `${path}.${map}.${key}`);
    }
    visit(node.additionalProperties, `${path}.additionalProperties`);
    if (Array.isArray(node.items)) node.items.forEach((item, i) => visit(item, `${path}.items[${i}]`));
    else visit(node.items, `${path}.items`);
    for (const key of ["anyOf", "oneOf", "allOf"] as const) {
      if (!Array.isArray(node[key])) continue;
      node[key].forEach((branch: unknown, i: number) => visit(branch, `${path}.${key}[${i}]`));
    }
  };
  visit(schema, at);
  return problems;
}

/** `schema` admitting no null: a `type` list without `null`, an `anyOf` /
 *  `oneOf` without its null branches; undefined when only null is left. */
export function withoutNull(schema: Schema): Schema | undefined {
  if (schema.type === "null") return undefined;
  let out = schema;
  if (Array.isArray(schema.type) && schema.type.includes("null")) {
    const types = schema.type.filter((type: unknown) => type !== "null");
    if (types.length === 0) return undefined;
    out = { ...out, type: types.length === 1 ? types[0] : types };
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = out[key];
    if (!Array.isArray(branches)) continue;
    const kept = branches.filter((branch: unknown) => !(isSchema(branch) && branch.type === "null" && Object.keys(branch).length === 1));
    if (kept.length === branches.length) continue;
    if (kept.length === 0) return undefined;
    const { [key]: _branches, ...rest } = out;
    out = kept.length === 1 && Object.keys(rest).length === 0 ? kept[0] : { ...rest, [key]: kept };
  }
  return out;
}

/** Each mismatch is told from the target's side: what the source's output
 *  lacks or holds against the member it fills. */
const ROLES = { source: "the source's output", target: "the member it fills" };

/** A node and the document its own `#/…` references resolve against. */
interface Located {
  readonly node: Schema;
  readonly document: Schema | undefined;
}

/** What an output holds under one key: the value's schema where it can be
 *  read (undefined where only its presence can), and whether every value of
 *  the output carries it. */
type Held =
  | { readonly kind: "held"; readonly at: Located | undefined; readonly certain: boolean }
  | { readonly kind: "absent" }
  | { readonly kind: "unknown" };

const UNKNOWN: Held = { kind: "unknown" };
const ABSENT: Held = { kind: "absent" };

const admitsNull = (node: Schema): boolean =>
  node.type === "null" ||
  (Array.isArray(node.type) && node.type.includes("null")) ||
  (["anyOf", "oneOf"] as const).some(
    (key) => Array.isArray(node[key]) && node[key].some((branch: unknown) => isSchema(branch) && branch.type === "null"),
  );

const typesOf = (node: Schema): string[] | undefined =>
  typeof node.type === "string" ? [node.type] : Array.isArray(node.type) ? node.type.filter((t: unknown): t is string => typeof t === "string") : undefined;

/** What `at`, a node of the source's output, holds under `key`, references
 *  followed through `shapes`. */
function heldAt(at: Located, key: string, shapes: NamedShapeLookup, seen: Set<object>): Held {
  const { node, document } = followSchemaReferences(at.node, at.document, shapes);
  if (typeof node.$ref === "string" || seen.has(node)) return UNKNOWN;
  seen.add(node);
  const nullable = admitsNull(node);
  const held = (child: unknown, certain: boolean): Held =>
    isSchema(child) ? { kind: "held", at: { node: child, document }, certain: certain && !nullable } : UNKNOWN;
  const required = Array.isArray(node.required) && node.required.includes(key);
  if (isSchema(node.properties) && Object.hasOwn(node.properties, key)) return held(node.properties[key], required);
  const types = typesOf(node);
  if (/^(0|[1-9][0-9]*)$/.test(key) && (types?.includes("array") || node.items !== undefined)) {
    if (Array.isArray(node.items)) return held(node.items[Number(key)], false);
    if (isSchema(node.items)) return held(node.items, false);
  }
  if (isSchema(node.patternProperties)) {
    for (const [pattern, child] of Object.entries(node.patternProperties)) {
      if (safeRegExp(pattern)?.test(key)) return held(child, false);
    }
  }
  const parts = (["allOf", "anyOf", "oneOf"] as const).flatMap((union) =>
    Array.isArray(node[union]) ? [{ union, readings: (node[union] as unknown[]).filter(isSchema).map((part) => heldAt({ node: part, document }, key, shapes, seen)) }] : [],
  );
  for (const { union, readings } of parts) {
    if (readings.length === 0) continue;
    if (union === "allOf") {
      // Every part holds, so a part declaring the member decides it.
      const found = readings.filter((r): r is Extract<Held, { kind: "held" }> => r.kind === "held");
      if (found.length > 0) {
        const certainly = found.find((r) => r.certain);
        const chosen = certainly ?? found[0]!;
        return { kind: "held", at: chosen.at, certain: (required || !!certainly) && !nullable };
      }
      if (readings.some((r) => r.kind === "unknown")) return UNKNOWN;
      continue;
    }
    // One branch holds: the member is carried only where every branch carries it.
    if (readings.some((r) => r.kind === "unknown")) return UNKNOWN;
    const found = readings.filter((r): r is Extract<Held, { kind: "held" }> => r.kind === "held");
    if (found.length === 0) continue;
    const certain = found.length === readings.length && found.every((r) => r.certain);
    const one = found.every((r) => r.at && r.at.document === found[0]!.at?.document);
    const at: Located | undefined =
      found.length === 1
        ? found[0]!.at
        : one
          ? { node: { anyOf: found.map((r) => r.at!.node) }, document: found[0]!.at!.document }
          : undefined;
    return { kind: "held", at, certain: (required || certain) && !nullable };
  }
  if (isSchema(node.additionalProperties)) return held(node.additionalProperties, false);
  if (node.additionalProperties === false) return ABSENT;
  if (isSchema(node.properties) || parts.length > 0) return ABSENT;
  if (types && !types.includes("object")) return ABSENT;
  if (node["x-telo-type"] !== undefined) return ABSENT;
  return UNKNOWN;
}

/** Whether `contract` requires `member`: its own `required`, or an `allOf` part's. */
function requiresMember(contract: Located, member: string, shapes: NamedShapeLookup, seen = new Set<object>()): boolean {
  const { node, document } = followSchemaReferences(contract.node, contract.document, shapes);
  if (seen.has(node)) return false;
  seen.add(node);
  if (Array.isArray(node.required) && node.required.includes(member)) return true;
  return Array.isArray(node.allOf) && node.allOf.some((part: unknown) => isSchema(part) && requiresMember({ node: part, document }, member, shapes, seen));
}

/** What an `outputTo` is held to: a comparison of the value handed over with
 *  the member it fills, or a refusal found reading the output. */
export type OutputToJudgement = { readonly comparison: SchemaComparison } | { readonly refusal: string };

/**
 * What a source producing `produced` is held to as `outputTo.member` of
 * `consumed`, with the value at `outputTo.from` in its output (the whole
 * output without one): the comparison whose conflicts are each a definite
 * mismatch, or the refusal itself where the output does not hold the pointer
 * or may lack it where the target requires the member — none when either side
 * declares no contract, the output's reading at the pointer cannot be
 * followed, or the target declares no such member (the holder's member check
 * reports that). `shapes` reads each named shape the pointer and the input
 * contract's root cross.
 */
export function outputToComparison(
  produced: Schema | undefined,
  consumed: Schema | undefined,
  outputTo: Pick<RefOutputTo, "member" | "from">,
  shapes: NamedShapeLookup,
): OutputToJudgement | undefined {
  if (!produced || !consumed) return undefined;
  const presented = withoutNull(produced);
  const contract = followSchemaReferences(consumed, consumed, shapes);
  const { member, from } = outputTo;
  const target = propertySchemas(contract.node).find(([key]) => key === member)?.[1];
  if (!presented || !isSchema(target)) return undefined;
  let at: Located | undefined = { node: presented, document: produced };
  let certain = true;
  for (const key of from ? pointerSegments(from) : []) {
    if (!at) return undefined;
    const held = heldAt(at, key, shapes, new Set());
    if (held.kind === "unknown") return undefined;
    if (held.kind === "absent") return { refusal: `the source's output declares nothing at '${from}'` };
    certain &&= held.certain;
    at = held.at;
  }
  if (!certain && requiresMember(contract, member, shapes)) {
    return { refusal: `the source's output may lack '${from}', and the member '${member}' it fills is required` };
  }
  if (!at) return undefined;
  const followed = followSchemaReferences(at.node, at.document, shapes);
  const value = withoutNull(followed.node);
  if (!value) return undefined;
  return {
    comparison: {
      kind: "schema",
      source: { schema: value, root: followed.document ?? value, at: "#" },
      target: { schema: target, root: contract.document ?? contract.node, at: `#/properties/${member}` },
      roles: ROLES,
      options: { targetRefusesUndeclared: true },
      references: "document",
    },
  };
}
