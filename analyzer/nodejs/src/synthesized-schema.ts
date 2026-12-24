/**
 * `x-telo-synthesized-schema: <S>` — on a schema node: the JSON Schema a value
 * of the node stands for, computed from the value by a schema expression `<S>`
 * (`from`, `schema`, `pick` / `omit`, `add`, `merge`, `either`, `cases`,
 * `stringify`, `mergePatch`). A tree
 * kind states, per node shape, the schema its value yields — the labels a query
 * keeps, the columns a projection selects — and one reader folds the tree.
 *
 * This file is the one reader: the expression grammar and its strict half
 * (`SYNTHESIZED_SCHEMA_INVALID` at the shape or kind holding it, the kernel's
 * `ERR_SYNTHESIZED_SCHEMA_INVALID` at registration), and the schema a value at a
 * place of a declaration stands for, memoized per declaration and place, so a
 * whole tree is folded once. `x-telo-property-name-of` reads its expressions
 * through it (`property-name-of.ts`), and every location reader that lands on a
 * synthesizing node — `x-telo-value-schema-from`, `x-telo-context-ref-from`,
 * `x-telo-context-from` — yields what it computes.
 *
 * Every pointer is a Relative JSON Pointer from the annotated node's VALUE
 * (`0` the value itself), resolved within the named shape (or the resource)
 * holding the annotation. A value whose content is not known before it runs —
 * an expression, a choice, a reference this scope cannot follow — yields the
 * open object, so doubt never refuses.
 *
 * Browser-safe: no Node built-ins.
 */
import { getRefIdentity, isCompiledValue, parseCanonicalTypeSchemaId } from "@telorun/sdk";
import { expansionTagOf, isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { readRelativePointer, type RelativePointer } from "./element-from-item.js";
import { MergePatchSchema, mergePatchRootProblem, renameDefinitions } from "./merge-patch-schema.js";
import { isRefSlot } from "./ref-slot.js";
import { followSchemaReferences, type NamedShapeLookup } from "./schema-reference.js";

export const SYNTHESIZED_SCHEMA = "x-telo-synthesized-schema";
export const SYNTHESIZED_SCHEMA_INVALID = "SYNTHESIZED_SCHEMA_INVALID";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

/** Why a case's `when` — `{ at, equals, absent }`, its omitted keys filled — decides nothing, or undefined. */
function caseWhenProblem(when: { at: unknown; equals: unknown; absent: unknown }): string | undefined {
  if (!readRelativePointer(when.at)) {
    return "'at' must be a relative JSON pointer — the levels to climb from the context holder, then a JSON Pointer ('0/options/mode')";
  }
  if (typeof when.absent !== "boolean") return "'absent' must be true or false — whether a value missing at 'at' makes the case apply";
  if (!Array.isArray(when.equals)) return "'equals' must be a list of the values at 'at' that make the case apply";
  if (when.equals.length === 0 && when.absent !== true) return "'equals' is empty and 'absent' is false, so it never applies";
  return undefined;
}

// ---------------------------------------------------------------------------
// The grammar

/** A name or a list of names: literal, or the string / string list at a pointer. */
export type SynthesisNames =
  | { readonly literal: readonly string[] }
  | { readonly at: RelativePointer; readonly written: string };

export interface SynthesisWhen {
  readonly at: RelativePointer;
  readonly written: string;
  readonly equals: readonly unknown[];
  readonly absent: boolean;
}

export type SynthesisExpression =
  | { readonly op: "from"; readonly at: RelativePointer; readonly written: string }
  | { readonly op: "schema"; readonly schema: Schema }
  | { readonly op: "pick" | "omit"; readonly operand: SynthesisExpression; readonly names: SynthesisNames }
  | {
      readonly op: "add";
      readonly operand: SynthesisExpression;
      readonly name: SynthesisNames;
      readonly schema: Schema;
      readonly required: boolean;
    }
  | { readonly op: "merge" | "either"; readonly operands: readonly SynthesisExpression[] }
  | { readonly op: "stringify" | "mergePatch"; readonly operand: SynthesisExpression }
  | {
      readonly op: "cases";
      readonly cases: readonly { readonly when: SynthesisWhen; readonly then: SynthesisExpression }[];
      readonly otherwise: SynthesisExpression;
    };

export type SynthesisRead = { readonly expression: SynthesisExpression } | { readonly invalid: string };

const OPERATORS = ["from", "schema", "pick", "omit", "add", "merge", "either", "cases", "stringify", "mergePatch"] as const;

const KEYS: Record<(typeof OPERATORS)[number], readonly string[]> = {
  from: ["from"],
  schema: ["schema"],
  pick: ["pick", "names"],
  omit: ["omit", "names"],
  add: ["add", "name", "schema", "required"],
  merge: ["merge"],
  either: ["either"],
  cases: ["cases", "otherwise"],
  stringify: ["stringify"],
  mergePatch: ["mergePatch"],
};

function readPointer(raw: unknown, what: string): RelativePointer | string {
  // A bare level count names the value that many levels up.
  if (typeof raw === "string" && /^(0|[1-9][0-9]*)$/.test(raw)) return { up: Number(raw), segments: [] };
  return (
    readRelativePointer(raw) ??
    `${what} must be a relative JSON pointer — the levels to climb from the annotated value, then a JSON Pointer ('0/metric/attributes'), or the level count alone ('3')`
  );
}

function readNames(raw: unknown, key: string, single: boolean): SynthesisNames | string {
  if (typeof raw === "string") return { literal: [raw] };
  if (!single && Array.isArray(raw) && raw.every((name) => typeof name === "string")) return { literal: raw as string[] };
  if (isSchema(raw) && Object.keys(raw).length === 1 && "at" in raw) {
    const at = readPointer(raw.at, `'${key}.at'`);
    return typeof at === "string" ? at : { at, written: String(raw.at) };
  }
  return single
    ? `'${key}' must be a property name or '{ at: <relative pointer> }' naming a string`
    : `'${key}' must be a list of property names, one name, or '{ at: <relative pointer> }' naming a string or a list of strings`;
}

/** The expression `raw` spells, or why it spells none (`invalid`, the end of a
 *  sentence about the annotation). */
export function readSynthesisExpression(raw: unknown, where = "the expression"): SynthesisRead {
  if (!isSchema(raw)) return { invalid: `${where} must be an object naming one operator (${OPERATORS.join(", ")})` };
  // `schema` is also a key of `add`, so beside `add` it names no operator.
  const ops = OPERATORS.filter((op) => op in raw && !(op === "schema" && "add" in raw));
  if (ops.length !== 1) {
    return {
      invalid:
        ops.length === 0
          ? `${where} names no operator — it takes one of ${OPERATORS.join(", ")}`
          : `${where} names ${ops.map((op) => `'${op}'`).join(" and ")}; an expression names one operator`,
    };
  }
  const op = ops[0]!;
  const extra = Object.keys(raw).find((key) => !KEYS[op].includes(key));
  if (extra !== undefined) return { invalid: `${where} has '${extra}', which is not a key of '${op}' — it takes ${KEYS[op].map((k) => `'${k}'`).join(", ")}` };
  const sub = (value: unknown, at: string): SynthesisRead => readSynthesisExpression(value, `${where}.${at}`);
  switch (op) {
    case "from": {
      const at = readPointer(raw.from, `${where}: 'from'`);
      return typeof at === "string" ? { invalid: at } : { expression: { op, at, written: String(raw.from) } };
    }
    case "schema":
      return isSchema(raw.schema)
        ? { expression: { op, schema: raw.schema } }
        : { invalid: `${where}: 'schema' must be a JSON Schema object` };
    case "pick":
    case "omit": {
      const operand = sub(raw[op], op);
      if ("invalid" in operand) return operand;
      if (!("names" in raw)) return { invalid: `${where}: '${op}' needs 'names'` };
      const names = readNames(raw.names, `${where}.names`, false);
      return typeof names === "string" ? { invalid: names } : { expression: { op, operand: operand.expression, names } };
    }
    case "add": {
      const operand = sub(raw.add, "add");
      if ("invalid" in operand) return operand;
      if (!("name" in raw)) return { invalid: `${where}: 'add' needs 'name'` };
      const name = readNames(raw.name, `${where}.name`, true);
      if (typeof name === "string") return { invalid: name };
      if (!isSchema(raw.schema)) return { invalid: `${where}: 'add' needs 'schema', the JSON Schema of the property it adds` };
      if ("required" in raw && typeof raw.required !== "boolean") return { invalid: `${where}: 'required' must be true or false` };
      return { expression: { op, operand: operand.expression, name, schema: raw.schema, required: raw.required !== false } };
    }
    case "stringify":
    case "mergePatch": {
      const operand = sub(raw[op], op);
      return "invalid" in operand ? operand : { expression: { op, operand: operand.expression } };
    }
    case "merge":
    case "either": {
      const list = raw[op];
      if (!Array.isArray(list) || list.length === 0) return { invalid: `${where}: '${op}' must be a non-empty list of expressions` };
      const operands: SynthesisExpression[] = [];
      for (const [index, item] of list.entries()) {
        const read = sub(item, `${op}[${index}]`);
        if ("invalid" in read) return read;
        operands.push(read.expression);
      }
      return { expression: { op, operands } };
    }
    case "cases": {
      const list = raw.cases;
      if (!Array.isArray(list) || list.length === 0) return { invalid: `${where}: 'cases' must be a non-empty list of '{ when, then }'` };
      if (!("otherwise" in raw)) return { invalid: `${where}: 'cases' needs 'otherwise', the expression no case matches` };
      const cases: { when: SynthesisWhen; then: SynthesisExpression }[] = [];
      for (const [index, entry] of list.entries()) {
        const at = `${where}.cases[${index}]`;
        if (!isSchema(entry) || Object.keys(entry).some((key) => key !== "when" && key !== "then") || !("then" in entry)) {
          return { invalid: `${at} must be '{ when, then }'` };
        }
        const when = entry.when;
        if (!isSchema(when)) return { invalid: `${at}.when must be '{ at, equals?, absent? }'` };
        const normalized = { at: when.at, equals: when.equals ?? [], absent: when.absent ?? false };
        const extra = Object.keys(when).find((key) => key !== "at" && key !== "equals" && key !== "absent");
        const problem = extra !== undefined ? `'${extra}' is not one of its keys — it takes 'at', 'equals' and 'absent'` : caseWhenProblem(normalized);
        if (problem !== undefined) return { invalid: `${at}.when: ${problem}` };
        const then = sub(entry.then, `cases[${index}].then`);
        if ("invalid" in then) return then;
        cases.push({
          when: { at: readRelativePointer(when.at)!, written: String(when.at), equals: normalized.equals, absent: normalized.absent },
          then: then.expression,
        });
      }
      const otherwise = sub(raw.otherwise, "otherwise");
      if ("invalid" in otherwise) return otherwise;
      return { expression: { op, cases, otherwise: otherwise.expression } };
    }
  }
}

/** Every relative pointer an expression reads, with what it is for. */
export function expressionPointers(
  expression: SynthesisExpression,
): Array<{ readonly at: RelativePointer; readonly written: string; readonly role: "from" | "names" | "name" | "when" }> {
  switch (expression.op) {
    case "from":
      return [{ at: expression.at, written: expression.written, role: "from" }];
    case "schema":
      return [];
    case "pick":
    case "omit":
      return [
        ...expressionPointers(expression.operand),
        ...("at" in expression.names ? [{ at: expression.names.at, written: expression.names.written, role: "names" as const }] : []),
      ];
    case "add":
      return [
        ...expressionPointers(expression.operand),
        ...("at" in expression.name ? [{ at: expression.name.at, written: expression.name.written, role: "name" as const }] : []),
      ];
    case "stringify":
    case "mergePatch":
      return expressionPointers(expression.operand);
    case "merge":
    case "either":
      return expression.operands.flatMap(expressionPointers);
    case "cases":
      return [
        ...expression.cases.flatMap(({ when, then }) => [
          { at: when.at, written: when.written, role: "when" as const },
          ...expressionPointers(then),
        ]),
        ...expressionPointers(expression.otherwise),
      ];
  }
}

/** The expressions `expression` is built from directly. */
function operandsOf(expression: SynthesisExpression): readonly SynthesisExpression[] {
  switch (expression.op) {
    case "from":
    case "schema":
      return [];
    case "pick":
    case "omit":
    case "add":
    case "stringify":
    case "mergePatch":
      return [expression.operand];
    case "merge":
    case "either":
      return expression.operands;
    case "cases":
      return [...expression.cases.map(({ then }) => then), expression.otherwise];
  }
}

/** The literal schemas an expression may stand for as written: a `schema`,
 *  or one a case yields. */
function literalRoots(expression: SynthesisExpression): readonly Schema[] {
  if (expression.op === "schema") return [expression.schema];
  if (expression.op === "cases") return operandsOf(expression).flatMap(literalRoots);
  return [];
}

/** Why each `mergePatch` in `expression` cannot patch its operand: a literal
 *  schema at its root, read in `document`, that admits no object. */
function mergePatchProblems(expression: SynthesisExpression, document: Schema, shapes: NamedShapeLookup | undefined): string[] {
  const own =
    expression.op === "mergePatch"
      ? literalRoots(expression.operand).flatMap((schema) => {
          const problem = mergePatchRootProblem(followSchemaReferences(schema, document, shapes).node);
          return problem === undefined ? [] : [`'mergePatch' patches an object, and its operand ${problem}`];
        })
      : [];
  return [...own, ...operandsOf(expression).flatMap((operand) => mergePatchProblems(operand, document, shapes))];
}

// ---------------------------------------------------------------------------
// The strict half: where an annotation sits, and what its pointers reach

/** One instance level of the walk from a document root: the schema node that
 *  admits the value there. */
interface Level {
  readonly node: Schema;
  readonly document: Schema;
}

export interface SchemaAnnotationSite {
  /** JSON Pointer of the annotated schema node inside the document. */
  readonly path: string;
  readonly node: Schema;
  readonly document: Schema;
  /** The value levels from the document root to the annotated value. */
  readonly levels: readonly Level[];
  /** The composite keyword the node is a branch of, when it is one. */
  readonly branchOf?: "oneOf" | "anyOf" | "allOf";
}

const escape = (segment: string | number): string => String(segment).replace(/~/g, "~0").replace(/\//g, "~1");

/**
 * Every node of `root` carrying `annotation`, with the value levels leading to
 * it — `properties`, `patternProperties`, `additionalProperties` and `items`
 * each a level, a composite branch and a document-local `$ref` none. A named
 * shape referenced from inside is another document, judged on its own.
 */
export function annotationSites(root: Schema, annotation: string): SchemaAnnotationSite[] {
  const out: SchemaAnnotationSite[] = [];
  const visit = (
    node: Schema,
    path: string,
    levels: Level[],
    branchOf: SchemaAnnotationSite["branchOf"],
    onPath: Set<object>,
  ): void => {
    if (onPath.has(node)) return;
    onPath.add(node);
    if (annotation in node) out.push({ path, node, document: root, levels, ...(branchOf ? { branchOf } : {}) });
    if (typeof node.$ref === "string" && node.$ref.startsWith("#")) {
      // A reference naming nothing in the document leaves the node itself.
      const target = followSchemaReferences(node, root, undefined);
      if (target.node !== node && (target.document === root || target.document === undefined)) {
        visit(target.node, path, levels, branchOf, onPath);
      }
    }
    const child = (value: unknown, at: string, nextLevels: Level[], nextBranch?: SchemaAnnotationSite["branchOf"]) => {
      if (isSchema(value)) visit(value, at, nextLevels, nextBranch, onPath);
    };
    for (const [name, value] of Object.entries(isSchema(node.properties) ? node.properties : {})) {
      child(value, `${path}/properties/${escape(name)}`, [...levels, { node: value, document: root }]);
    }
    for (const [pattern, value] of Object.entries(isSchema(node.patternProperties) ? node.patternProperties : {})) {
      child(value, `${path}/patternProperties/${escape(pattern)}`, [...levels, { node: value, document: root }]);
    }
    if (isSchema(node.additionalProperties)) {
      child(node.additionalProperties, `${path}/additionalProperties`, [...levels, { node: node.additionalProperties, document: root }]);
    }
    if (isSchema(node.items)) child(node.items, `${path}/items`, [...levels, { node: node.items, document: root }]);
    for (const keyword of ["oneOf", "anyOf", "allOf"] as const) {
      (Array.isArray(node[keyword]) ? node[keyword] : []).forEach((branch: unknown, index: number) =>
        child(branch, `${path}/${keyword}/${index}`, levels, keyword),
      );
    }
    onPath.delete(node);
  };
  visit(root, "", [{ node: root, document: root }], undefined, new Set());
  // One site per annotated node and level count: a `$defs` entry referenced
  // from several places is judged once per depth it is reached at.
  const seen = new Set<string>();
  return out.filter((site) => {
    const key = `${site.path}\0${site.levels.length}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The schema nodes a member name or index reaches from `node`, in any branch. */
function membersOf(node: Schema, document: Schema, segment: string, shapes: NamedShapeLookup | undefined): Level[] {
  const out: Level[] = [];
  const seen = new Set<object>();
  const walk = (at: Schema, doc: Schema): void => {
    const reached = followSchemaReferences(at, doc, shapes);
    const resolved = reached.node;
    const rdoc = reached.document ?? doc;
    if (seen.has(resolved)) return;
    seen.add(resolved);
    if (/^(0|[1-9][0-9]*)$/.test(segment) && isSchema(resolved.items)) out.push({ node: resolved.items, document: rdoc });
    if (isSchema(resolved.properties) && isSchema(resolved.properties[segment])) {
      out.push({ node: resolved.properties[segment], document: rdoc });
    } else if (isSchema(resolved.additionalProperties)) {
      out.push({ node: resolved.additionalProperties, document: rdoc });
    }
    for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
      for (const branch of Array.isArray(resolved[keyword]) ? resolved[keyword] : []) if (isSchema(branch)) walk(branch, rdoc);
    }
  };
  walk(node, document);
  return out;
}

/** Whether a node, through its references and union branches, synthesizes. */
function synthesizesAnywhere(node: Schema, document: Schema, shapes: NamedShapeLookup | undefined): boolean {
  const seen = new Set<object>();
  const walk = (at: Schema, doc: Schema): boolean => {
    if (SYNTHESIZED_SCHEMA in at) return true;
    const reached = followSchemaReferences(at, doc, shapes);
    if (seen.has(reached.node)) return false;
    seen.add(reached.node);
    if (SYNTHESIZED_SCHEMA in reached.node) return true;
    return ["oneOf", "anyOf", "allOf"].some((keyword) =>
      (Array.isArray(reached.node[keyword]) ? reached.node[keyword] : []).some(
        (branch: unknown) => isSchema(branch) && walk(branch, reached.document ?? doc),
      ),
    );
  };
  return walk(node, document);
}

function holdsSlotAnywhere(node: Schema, document: Schema, shapes: NamedShapeLookup | undefined): boolean {
  const seen = new Set<object>();
  const walk = (at: Schema, doc: Schema): boolean => {
    if (isRefSlot(at)) return true;
    const reached = followSchemaReferences(at, doc, shapes);
    if (seen.has(reached.node)) return false;
    seen.add(reached.node);
    if (isRefSlot(reached.node)) return true;
    return ["oneOf", "anyOf", "allOf"].some((keyword) =>
      (Array.isArray(reached.node[keyword]) ? reached.node[keyword] : []).some(
        (branch: unknown) => isSchema(branch) && walk(branch, reached.document ?? doc),
      ),
    );
  };
  return walk(node, document);
}

/** Whether every node admits only a string (or, `list`, a list of strings). */
function namesStrings(nodes: readonly Level[], list: boolean, shapes: NamedShapeLookup | undefined): boolean {
  // A union reaching itself again admits on that branch only what its other
  // branches do.
  const isString = (node: Schema, doc: Schema, onPath: ReadonlySet<object> = new Set()): boolean => {
    const reached = followSchemaReferences(node, doc, shapes);
    const resolved = reached.node;
    if (resolved.type === "string") return true;
    if (onPath.has(resolved)) return true;
    const next = new Set([...onPath, resolved]);
    const branches = [...(Array.isArray(resolved.anyOf) ? resolved.anyOf : []), ...(Array.isArray(resolved.oneOf) ? resolved.oneOf : [])];
    return branches.length > 0 && branches.every((branch: unknown) => isSchema(branch) && isString(branch, reached.document ?? doc, next));
  };
  return (
    nodes.length > 0 &&
    nodes.every(({ node, document }) => {
      if (isString(node, document)) return true;
      if (!list) return false;
      const resolved = followSchemaReferences(node, document, shapes).node;
      return resolved.type === "array" && isSchema(resolved.items) && isString(resolved.items, document);
    })
  );
}

/**
 * Why the relative pointer `at`, read from the value levels `levels` (the last
 * the annotated value), is wrong for `role` — or undefined. A pointer climbing
 * above the document root is refused; one crossing a reference slot is judged
 * only up to the slot, since what lies beyond is the named declaration's.
 */
export function relativePointerProblem(
  levels: readonly Level[],
  at: RelativePointer,
  written: string,
  role: "from" | "names" | "name" | "when",
  shapes: NamedShapeLookup | undefined,
  rootIsResource: boolean,
): string | undefined {
  const start = levels.length - 1 - at.up;
  if (start < 0) {
    return rootIsResource
      ? `'${written}' climbs ${at.up} level${at.up === 1 ? "" : "s"} from the annotated value, above the resource`
      : `'${written}' climbs ${at.up} level${at.up === 1 ? "" : "s"} from the annotated value, out of the named shape holding it`;
  }
  let nodes: Level[] = [levels[start]!];
  for (const [index, segment] of at.segments.entries()) {
    if (role === "from" && nodes.some(({ node, document }) => holdsSlotAnywhere(node, document, shapes))) return undefined;
    nodes = nodes.flatMap(({ node, document }) => membersOf(node, document, segment, shapes));
    if (nodes.length === 0) return `'${written}' names '${at.segments.slice(0, index + 1).join("/")}', which the schema does not declare there`;
  }
  switch (role) {
    case "from":
      return nodes.some(
        ({ node, document }) => holdsSlotAnywhere(node, document, shapes) || synthesizesAnywhere(node, document, shapes),
      )
        ? undefined
        : `'${written}' reaches neither a type field (a reference slot) nor a node carrying '${SYNTHESIZED_SCHEMA}'`;
    case "names":
      return namesStrings(nodes, true, shapes) ? undefined : `'${written}' names no string or list of strings`;
    case "name":
      return namesStrings(nodes, false, shapes) ? undefined : `'${written}' names no string`;
    case "when":
      return undefined;
  }
}

/**
 * Every problem of an annotation whose value is a schema expression, in the
 * document `root`: a malformed expression, a pointer out of the document or at
 * the wrong thing, and — for `x-telo-synthesized-schema` — an annotated branch
 * of a union that is no `oneOf`.
 */
export function schemaExpressionProblems(
  root: Schema | undefined,
  annotation: string,
  shapes: NamedShapeLookup | undefined,
  rootIsResource: boolean,
  readExpression: (node: Schema) => SynthesisRead = (node) => readSynthesisExpression(node[annotation]),
): Array<{ readonly path: string; readonly message: string }> {
  if (!isSchema(root)) return [];
  const out: Array<{ path: string; message: string }> = [];
  const seen = new Set<string>();
  const push = (path: string, message: string): void => {
    const key = `${path}\0${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ path, message });
  };
  for (const site of annotationSites(root, annotation)) {
    const at = `${site.path}/${annotation}`;
    if (annotation === SYNTHESIZED_SCHEMA && site.branchOf === "anyOf") {
      push(at, "it is on a branch of an 'anyOf'; a union whose branches synthesize must be a 'oneOf', so one branch decides what a value stands for");
    }
    const read = readExpression(site.node);
    if ("invalid" in read) {
      push(at, read.invalid);
      continue;
    }
    for (const pointer of expressionPointers(read.expression)) {
      const problem = relativePointerProblem(site.levels, pointer.at, pointer.written, pointer.role, shapes, rootIsResource);
      if (problem !== undefined) push(at, problem);
    }
    for (const problem of mergePatchProblems(read.expression, site.document, shapes)) push(at, problem);
  }
  return out;
}

/** {@link schemaExpressionProblems} for `x-telo-synthesized-schema`. */
export function synthesizedSchemaProblems(
  root: Schema | undefined,
  shapes: NamedShapeLookup | undefined,
  rootIsResource: boolean,
): Array<{ readonly path: string; readonly message: string }> {
  return schemaExpressionProblems(root, SYNTHESIZED_SCHEMA, shapes, rootIsResource);
}

// ---------------------------------------------------------------------------
// The model a fold computes

interface PropertyEntry {
  readonly schema: Schema;
  readonly required: boolean;
  /** The document a local reference inside `schema` resolves against, where
   *  it is known. */
  readonly document?: Schema;
}

/** An object schema as the operators see it: its properties, which it
 *  requires, whether it admits others and, when it does, their schema (`rest`,
 *  absent where an undeclared member may be anything, `restDocument` the
 *  document its local references resolve against), and the `$defs` its member
 *  schemas reference (`defs`). */
export interface SynthesizedObject {
  readonly open: boolean;
  readonly rest?: Schema;
  readonly restDocument?: Schema;
  readonly properties: ReadonlyMap<string, PropertyEntry>;
  readonly defs?: Readonly<Record<string, Schema>>;
}

const OPEN: SynthesizedObject = { open: true, properties: new Map() };

const TEXT: Schema = { type: "string" };

/** The JSON Schema a synthesized object is. */
export function synthesizedObjectSchema(model: SynthesizedObject): Schema {
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const [name, entry] of model.properties) {
    properties[name] = entry.schema;
    if (entry.required) required.push(name);
  }
  return {
    type: "object",
    ...(model.properties.size > 0 ? { properties } : {}),
    ...(required.length > 0 ? { required } : {}),
    ...(!model.open ? { additionalProperties: false } : model.rest ? { additionalProperties: model.rest } : {}),
    ...(model.defs && Object.keys(model.defs).length > 0 ? { $defs: model.defs } : {}),
  };
}

/** A schema read as an object model: its own `properties` / `required` /
 *  `additionalProperties`, through its references; anything else is open. */
export function objectModelOf(schema: Schema | undefined, document: Schema | undefined, shapes: NamedShapeLookup | undefined): SynthesizedObject {
  if (!isSchema(schema)) return OPEN;
  const reached = followSchemaReferences(schema, document ?? schema, shapes);
  const node = reached.node;
  const doc = reached.document ?? document ?? schema;
  const additional = node.additionalProperties;
  if (!isSchema(node.properties) && additional !== false && !isSchema(additional)) return OPEN;
  if (Array.isArray(node.anyOf) || Array.isArray(node.oneOf) || Array.isArray(node.allOf)) return OPEN;
  const required = new Set(Array.isArray(node.required) ? node.required.filter((n: unknown) => typeof n === "string") : []);
  const properties = new Map<string, PropertyEntry>();
  for (const [name, member] of Object.entries(isSchema(node.properties) ? node.properties : {})) {
    const resolved = !isSchema(member)
      ? { node: {}, document: doc }
      : namesShape(member)
        ? { node: member, document: doc }
        : followSchemaReferences(member, doc, shapes);
    properties.set(name, { schema: resolved.node, required: required.has(name), document: resolved.document ?? doc });
  }
  // A member a pattern may also claim has no one schema.
  const rest = isSchema(additional) && !isSchema(node.patternProperties) ? followSchemaReferences(additional, doc, shapes) : undefined;
  return { ...withRest(additional !== false, rest?.node, rest?.document ?? doc), properties };
}

/** A member naming a named shape by its canonical id, kept as the reference:
 *  the shape stays one document wherever the synthesized schema is read. */
function namesShape(member: Schema): boolean {
  if (typeof member.$ref !== "string") return false;
  const hash = member.$ref.indexOf("#");
  return parseCanonicalTypeSchemaId(hash < 0 ? member.$ref : member.$ref.slice(0, hash)) !== null;
}

const sameSchema = (a: Schema, b: Schema): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** One schema admitting each of `schemas`; undefined (anything) when one is. */
function unionOf(schemas: readonly (Schema | undefined)[]): Schema | undefined {
  const distinct: Schema[] = [];
  for (const schema of schemas) {
    if (schema === undefined) return undefined;
    if (!distinct.some((s) => sameSchema(s, schema))) distinct.push(schema);
  }
  return distinct.length === 1 ? distinct[0] : { anyOf: distinct };
}

/** The one document every schema of a union resolves against, or undefined
 *  where they differ. */
function sharedDocument(documents: readonly (Schema | undefined)[]): Schema | undefined {
  const [first, ...others] = documents;
  return others.every((document) => document === first) ? first : undefined;
}

/** The schema of an undeclared member of every open operand together. */
function restOf(operands: readonly SynthesizedObject[]): { rest: Schema | undefined; restDocument: Schema | undefined } {
  const open = operands.filter((o) => o.open);
  return { rest: unionOf(open.map((o) => o.rest)), restDocument: sharedDocument(open.map((o) => o.restDocument)) };
}

const withRest = (open: boolean, rest: Schema | undefined, restDocument: Schema | undefined) =>
  open && rest ? { open, rest, ...(restDocument ? { restDocument } : {}) } : { open };

const defsOf = (model: SynthesizedObject) => (model.defs ? { defs: model.defs } : {});

/** The operands with one set of `$defs` between them: an operand whose
 *  definitions disagree with an earlier one's under a key has each of its keys
 *  another holds renamed, its references with them. */
function joinDefinitions(operands: readonly SynthesizedObject[]): { operands: SynthesizedObject[]; defs?: Record<string, Schema> } {
  const defs: Record<string, Schema> = {};
  const joined = operands.map((operand) => {
    if (!operand.defs) return operand;
    const own = operand.defs;
    const clashes = Object.keys(own).some((key) => key in defs && !sameSchema(defs[key]!, own[key]!));
    let renamed = operand;
    if (clashes) {
      const renames = new Map<string, string>();
      for (const key of Object.keys(own)) {
        if (!(key in defs)) continue;
        let index = 2;
        while (`${key}${index}` in defs || `${key}${index}` in own) index++;
        renames.set(key, `${key}${index}`);
      }
      renamed = renameModel(operand, renames);
    }
    Object.assign(defs, renamed.defs);
    return renamed;
  });
  return { operands: joined, ...(Object.keys(defs).length > 0 ? { defs } : {}) };
}

function renameModel(model: SynthesizedObject, renames: ReadonlyMap<string, string>): SynthesizedObject {
  const defs = Object.fromEntries(
    Object.entries(model.defs ?? {}).map(([key, schema]) => [renames.get(key) ?? key, renameDefinitions(schema, renames) as Schema]),
  );
  const document = { $defs: defs };
  const moved = (at: Schema | undefined) => (at?.$defs === model.defs ? document : at);
  const properties = new Map(
    [...model.properties].map(([name, entry]) => [
      name,
      { ...entry, schema: renameDefinitions(entry.schema, renames) as Schema, document: moved(entry.document) },
    ]),
  );
  const rest = model.rest ? (renameDefinitions(model.rest, renames) as Schema) : undefined;
  return { ...withRest(model.open, rest, moved(model.restDocument)), properties, defs };
}

function pick(operand: SynthesizedObject, names: readonly string[] | undefined): SynthesizedObject {
  if (names === undefined) return OPEN;
  const properties = new Map<string, PropertyEntry>();
  for (const name of names) {
    const entry = operand.properties.get(name);
    if (entry) properties.set(name, entry);
    else if (operand.open) properties.set(name, { schema: operand.rest ?? {}, required: false, document: operand.restDocument });
  }
  return { open: false, properties, ...defsOf(operand) };
}

function omit(operand: SynthesizedObject, names: readonly string[] | undefined): SynthesizedObject {
  if (names === undefined) {
    return {
      ...withRest(true, operand.rest, operand.restDocument),
      properties: new Map([...operand.properties].map(([n, e]) => [n, { ...e, required: false }])),
      ...defsOf(operand),
    };
  }
  const properties = new Map(operand.properties);
  for (const name of names) properties.delete(name);
  return { ...withRest(operand.open, operand.rest, operand.restDocument), properties, ...defsOf(operand) };
}

function merge(written: readonly SynthesizedObject[]): SynthesizedObject {
  const { operands, defs } = joinDefinitions(written);
  const properties = new Map<string, PropertyEntry>();
  for (const operand of operands) {
    for (const [name, entry] of operand.properties) {
      const known = properties.get(name);
      properties.set(name, { ...entry, required: entry.required || (known?.required ?? false) });
    }
  }
  const { rest, restDocument } = restOf(operands);
  return { ...withRest(operands.some((o) => o.open), rest, restDocument), properties, ...(defs ? { defs } : {}) };
}

function either(written: readonly SynthesizedObject[]): SynthesizedObject {
  const { operands, defs } = joinDefinitions(written);
  const names = new Set(operands.flatMap((o) => [...o.properties.keys()]));
  const properties = new Map<string, PropertyEntry>();
  for (const name of names) {
    const entries = operands.map((o) => o.properties.get(name));
    // An operand that may hold any property may hold this one as its undeclared members are.
    const held = entries.flatMap((e, i) =>
      e ? [{ schema: e.schema, document: e.document }] : operands[i]!.open ? [{ schema: operands[i]!.rest, document: operands[i]!.restDocument }] : [],
    );
    const document = sharedDocument(held.map((h) => h.document));
    properties.set(name, {
      schema: unionOf(held.map((h) => h.schema)) ?? {},
      required: entries.every((e) => e?.required === true),
      ...(document ? { document } : {}),
    });
  }
  const { rest, restDocument } = restOf(operands);
  return { ...withRest(operands.some((o) => o.open), rest, restDocument), properties, ...(defs ? { defs } : {}) };
}

/** The object a merge patch of the operand is: every member optional, its
 *  patch or `null` (`merge-patch-schema.ts`); closedness and the schema of an
 *  undeclared member, patched, kept. */
function mergePatch(operand: SynthesizedObject, shapes: NamedShapeLookup | undefined): SynthesizedObject {
  const patcher = new MergePatchSchema(shapes);
  const document = { $defs: patcher.definitions };
  const properties = new Map<string, PropertyEntry>();
  for (const [name, entry] of operand.properties) {
    properties.set(name, { schema: patcher.member(entry.schema, entry.document) as Schema, required: false, document });
  }
  const rest = operand.open && operand.rest ? (patcher.member(operand.rest, operand.restDocument) as Schema) : undefined;
  return {
    ...withRest(operand.open, rest, document),
    properties,
    ...(Object.keys(patcher.definitions).length > 0 ? { defs: patcher.definitions } : {}),
  };
}

/** Whether every value `schema` admits is a JSON string, with no value type
 *  read from it: `type: string`, a string `enum` / `const`, or a union of these. */
function admitsOnlyText(schema: Schema): boolean {
  if ("x-telo-type" in schema) return false;
  if (schema.type === "string") return true;
  if (schema.type !== undefined) return false;
  if ("const" in schema) return typeof schema.const === "string";
  if (Array.isArray(schema.enum)) return schema.enum.length > 0 && schema.enum.every((v: unknown) => typeof v === "string");
  for (const keyword of ["anyOf", "oneOf"] as const) {
    const branches = schema[keyword];
    if (Array.isArray(branches)) return branches.length > 0 && branches.every((b: unknown) => isSchema(b) && admitsOnlyText(b));
  }
  return false;
}

/** The object whose members are the operand's as text: a member admitting
 *  only text keeps its schema, every other is `{ type: string }`; requiredness
 *  and closedness are kept, and an open object's undeclared members are text. */
function stringify(operand: SynthesizedObject): SynthesizedObject {
  const text = (schema: Schema | undefined): Schema => (schema && admitsOnlyText(schema) ? schema : TEXT);
  const properties = new Map<string, PropertyEntry>();
  for (const [name, entry] of operand.properties) properties.set(name, { ...entry, schema: text(entry.schema) });
  return { ...withRest(operand.open, text(operand.rest), operand.restDocument), properties, ...defsOf(operand) };
}

// ---------------------------------------------------------------------------
// The fold over a declaration's value

/** What folding a declaration needs from its host. */
export interface SynthesisHost {
  /** The author-facing schema of `declaration`'s kind, inheritance resolved,
   *  the kind resolved in the module scope of `scope` — the declaration itself,
   *  or the one an inline declaration is written in. */
  kindSchemaOf(declaration: Record<string, any>, scope: Record<string, any>): Schema | undefined;
  /** The named shapes `declaration`'s kind schema reads through. */
  shapesFor(declaration: Record<string, any>): NamedShapeLookup | undefined;
  /** The declaration the value at a reference slot of `holder` names, or
   *  undefined where this scope cannot follow it. */
  declarationAt(value: unknown, holder: Record<string, any>): Record<string, any> | undefined;
  /** The JSON Schema the type field value `value` of `holder` names. */
  typeSchemaOf(value: unknown, holder: Record<string, any>): Schema | undefined;
  /** The type field `declaration`'s contract for `direction` resolves to — its
   *  own, else its kind's nearest along `extends` — with the declaration holding
   *  it, or undefined where none declares one. */
  contractOf(
    declaration: Record<string, any>,
    direction: "inputType" | "outputType",
  ): { readonly value: unknown; readonly holder: Record<string, any> } | undefined;
}

/** A value whose content is known only once it is evaluated or chosen. */
function undecided(value: unknown): boolean {
  return isCompiledValue(value) || (isTaggedSentinel(value) && !isRefSentinel(value)) || expansionTagOf(value) !== undefined;
}

const typeMatches = (type: unknown, value: unknown): boolean => {
  const one = (t: unknown): boolean => {
    switch (t) {
      case "string":
        return typeof value === "string";
      case "number":
        return typeof value === "number" || typeof value === "bigint";
      case "integer":
        return (typeof value === "number" && Number.isInteger(value)) || typeof value === "bigint";
      case "boolean":
        return typeof value === "boolean";
      case "null":
        return value === null;
      case "array":
        return Array.isArray(value);
      case "object":
        return isSchema(value);
      default:
        return true;
    }
  };
  return Array.isArray(type) ? type.some(one) : one(type);
};

/** Whether `value` fits `node` on the keywords that tell one branch of a union
 *  from another, read without descending into its members. `answers` holds each
 *  node's answer once: one met beneath itself closes an in-place cycle, refused
 *  where it is declared, and refuses nothing. */
function admits(
  value: unknown,
  node: Schema,
  document: Schema,
  shapes: NamedShapeLookup | undefined,
  answers: Map<object, boolean> = new Map(),
): boolean {
  const reached = followSchemaReferences(node, document, shapes);
  const known = answers.get(reached.node);
  if (known !== undefined) return known;
  answers.set(reached.node, true);
  const fits = admitsHere(value, reached.node, reached.document ?? document, shapes, answers);
  answers.set(reached.node, fits);
  return fits;
}

function admitsHere(
  value: unknown,
  resolved: Schema,
  doc: Schema,
  shapes: NamedShapeLookup | undefined,
  answers: Map<object, boolean>,
): boolean {
  if (resolved.type !== undefined && !typeMatches(resolved.type, value)) return false;
  if ("const" in resolved && JSON.stringify(resolved.const) !== JSON.stringify(value)) return false;
  if (Array.isArray(resolved.enum) && !resolved.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(value))) return false;
  if (isSchema(value)) {
    // A live resource a kernel handed on holds no declared member.
    const live = getRefIdentity(value) !== undefined;
    if (Array.isArray(resolved.required) && !resolved.required.every((k: unknown) => typeof k === "string" && !live && k in value)) return false;
    if (resolved.additionalProperties === false) {
      const declared = new Set(Object.keys(isSchema(resolved.properties) ? resolved.properties : {}));
      const patterns = Object.keys(isSchema(resolved.patternProperties) ? resolved.patternProperties : {});
      for (const key of Object.keys(value)) {
        if (declared.has(key)) continue;
        if (patterns.some((p) => new RegExp(p, "u").test(key))) continue;
        return false;
      }
    }
  }
  if (Array.isArray(resolved.allOf) && !resolved.allOf.every((b: unknown) => !isSchema(b) || admits(value, b, doc, shapes, answers))) return false;
  for (const keyword of ["anyOf", "oneOf"] as const) {
    if (Array.isArray(resolved[keyword]) && !resolved[keyword].some((b: unknown) => isSchema(b) && admits(value, b, doc, shapes, answers))) {
      return false;
    }
  }
  return true;
}

/** The schema layers admitting `value` at `node`: the node through its
 *  references, then each union branch the value fits, recursively. */
function layersFor(value: unknown, node: Schema, document: Schema, shapes: NamedShapeLookup | undefined): Level[] {
  const out: Level[] = [];
  const seen = new Set<object>();
  const walk = (at: Schema, doc: Schema): void => {
    if (SYNTHESIZED_SCHEMA in at && !seen.has(at)) {
      seen.add(at);
      out.push({ node: at, document: doc });
    }
    const reached = followSchemaReferences(at, doc, shapes);
    const resolved = reached.node;
    const rdoc = reached.document ?? doc;
    if (seen.has(resolved)) return;
    seen.add(resolved);
    out.push({ node: resolved, document: rdoc });
    for (const branch of Array.isArray(resolved.allOf) ? resolved.allOf : []) if (isSchema(branch)) walk(branch, rdoc);
    for (const keyword of ["oneOf", "anyOf"] as const) {
      const branches = (Array.isArray(resolved[keyword]) ? resolved[keyword] : []).filter(isSchema);
      if (branches.length === 0) continue;
      if (undecided(value)) continue;
      const fitting = branches.filter((branch: Schema) => admits(value, branch, rdoc, shapes));
      // A oneOf decides by its one fitting branch; anything else is not known.
      if (keyword === "oneOf" && fitting.length !== 1) continue;
      for (const branch of fitting) walk(branch, rdoc);
    }
  };
  walk(node, document);
  return out;
}

/** One level of a declaration's value: what it holds, and the schema layers
 *  admitting it. */
export interface Place {
  readonly value: unknown;
  readonly layers: readonly Level[];
}

/** Whether a walk stops at `value`: one not decided yet, or a live resource a
 *  kernel placed there, whose members are no part of the declaration. */
function opaque(value: unknown): boolean {
  return undecided(value) || (isSchema(value) && getRefIdentity(value) !== undefined);
}

function childOf(place: Place, segment: string, shapes: NamedShapeLookup | undefined): Place | undefined {
  const container = place.value;
  let value: unknown;
  if (Array.isArray(container) && /^(0|[1-9][0-9]*)$/.test(segment)) value = container[Number(segment)];
  else if (isSchema(container) && !opaque(container)) value = container[segment];
  else return undefined;
  // One level per node: two layers reaching one member through a union would
  // otherwise double the layers at every level of a recursive shape.
  const nodes = distinctLevels(place.layers.flatMap(({ node, document }) => membersOf(node, document, segment, shapes)));
  if (value === undefined) {
    const declared = nodes.find(({ node, document }) => "default" in followSchemaReferences(node, document, shapes).node);
    if (declared) {
      value = followSchemaReferences(declared.node, declared.document, shapes).node.default;
    }
  }
  const layers = distinctLevels(nodes.flatMap(({ node, document }) => layersFor(value, node, document, shapes)));
  return { value, layers };
}

function distinctLevels(levels: readonly Level[]): Level[] {
  const seen = new Map<object, Set<object>>();
  return levels.filter(({ node, document }) => {
    const documents = seen.get(node) ?? new Set<object>();
    if (documents.has(document)) return false;
    seen.set(node, documents.add(document));
    return true;
  });
}

const synthesisOf = (layers: readonly Level[]): { node: Schema; document: Schema } | undefined => {
  for (const layer of layers) if (SYNTHESIZED_SCHEMA in layer.node) return layer;
  return undefined;
};

const holdsSlot = (layers: readonly Level[]): boolean => layers.some(({ node }) => isRefSlot(node));

/** One fold: a memo of every place computed, per declaration. */
export class SchemaSynthesis {
  private readonly memo = new WeakMap<object, Map<string, SynthesizedObject | null>>();
  private readonly schemas = new WeakMap<SynthesizedObject, Schema>();
  private readonly active = new Set<string>();
  private readonly declarationIds = new WeakMap<object, number>();
  /** An inline declaration → the declaration it is written in, whose module
   *  scope its kind resolves in. */
  private readonly writers = new WeakMap<object, Record<string, any>>();
  private nextId = 0;

  constructor(private readonly host: SynthesisHost) {}

  /** The schema the value at `pointer` (segments) of `declaration` stands for,
   *  or undefined where the node there carries no annotation. */
  schemaAt(declaration: Record<string, any>, pointer: readonly string[]): Schema | undefined {
    const model = this.modelAt(declaration, pointer) ?? this.referencedShapeAt(declaration, pointer);
    if (!model) return undefined;
    // One schema object per computed model, so a validator memoized on the
    // schema stays warm.
    let schema = this.schemas.get(model);
    if (!schema) {
      schema = synthesizedObjectSchema(model);
      this.schemas.set(model, schema);
    }
    return schema;
  }

  /** {@link schemaAt} as the object model the operators read. */
  modelAt(declaration: Record<string, any>, pointer: readonly string[]): SynthesizedObject | undefined {
    const stack = this.walk(declaration, pointer);
    if (!stack) return undefined;
    return this.foldAt(declaration, pointer, stack);
  }

  /** What the declaration a reference slot at `pointer` names stands for,
   *  where its kind's schema root synthesizes. */
  private referencedShapeAt(declaration: Record<string, any>, pointer: readonly string[]): SynthesizedObject | undefined {
    if (pointer.length === 0) return undefined;
    const stack = this.walk(declaration, pointer);
    const place = stack?.[stack.length - 1];
    if (!place || !holdsSlot(place.layers)) return undefined;
    return this.referencedShape(place.value, declaration);
  }

  private referencedShape(value: unknown, holder: Record<string, any>): SynthesizedObject | undefined {
    if (value === undefined || typeof value === "string" || undecided(value)) return undefined;
    const named = this.declarationAt(value, holder);
    if (!named) return undefined;
    const stack = this.walk(named, []);
    return stack ? this.foldAt(named, [], stack) : undefined;
  }

  /**
   * Every place of `declaration`'s value whose schema node carries
   * `annotation`, with the node and the places leading to it — the value walked
   * with its kind's schema, a union read through the branch the value fits.
   */
  annotatedPlaces(declaration: Record<string, any>, annotation: string): AnnotatedPlace[] {
    const root = this.walk(declaration, []);
    if (!root) return [];
    const shapes = this.host.shapesFor(declaration);
    const out: AnnotatedPlace[] = [];
    const visit = (stack: Place[], pointer: string[]): void => {
      const place = stack[stack.length - 1]!;
      const carrier = place.layers.find(({ node }) => annotation in node);
      if (carrier) out.push({ pointer, stack, node: carrier.node, document: carrier.document });
      if (opaque(place.value)) return;
      const keys = Array.isArray(place.value)
        ? place.value.map((_, index) => String(index))
        : isSchema(place.value)
          ? Object.keys(place.value)
          : [];
      for (const key of keys) {
        const child = childOf(place, key, shapes);
        if (child && child.layers.length > 0) visit([...stack, child], [...pointer, key]);
      }
    };
    visit(root, []);
    return out;
  }

  /** What `expression` yields at a place {@link annotatedPlaces} found. */
  evaluateAt(declaration: Record<string, any>, place: AnnotatedPlace, expression: SynthesisExpression): SynthesizedObject {
    return this.evaluate(expression, { declaration, pointer: place.pointer, stack: place.stack, document: place.document });
  }

  /** The value at `pointer` with the places leading to it, or undefined where
   *  the declaration's kind is not known. */
  private walk(declaration: Record<string, any>, pointer: readonly string[]): Place[] | undefined {
    const schema = this.host.kindSchemaOf(declaration, this.writerOf(declaration));
    if (!isSchema(schema)) return undefined;
    const shapes = this.host.shapesFor(declaration);
    const stack: Place[] = [{ value: declaration, layers: layersFor(declaration, schema, schema, shapes) }];
    for (const segment of pointer) {
      const next = childOf(stack[stack.length - 1]!, segment, shapes);
      if (!next) return undefined;
      stack.push(next);
    }
    return stack;
  }

  /** The declaration a value at a reference slot of `holder` names; an inline
   *  one is written where `holder` is. */
  private declarationAt(value: unknown, holder: Record<string, any>): Record<string, any> | undefined {
    const named = this.host.declarationAt(value, holder);
    if (named && named === value && !this.writers.has(named)) this.writers.set(named, this.writerOf(holder));
    return named;
  }

  private writerOf(declaration: Record<string, any>): Record<string, any> {
    return this.writers.get(declaration) ?? declaration;
  }

  private idOf(declaration: object): number {
    let id = this.declarationIds.get(declaration);
    if (id === undefined) {
      id = this.nextId++;
      this.declarationIds.set(declaration, id);
    }
    return id;
  }

  private foldAt(declaration: Record<string, any>, pointer: readonly string[], stack: readonly Place[]): SynthesizedObject | undefined {
    const place = stack[stack.length - 1]!;
    const synthesis = synthesisOf(place.layers);
    if (!synthesis) return undefined;
    const key = pointer.join("/");
    let byPlace = this.memo.get(declaration);
    if (!byPlace) {
      byPlace = new Map();
      this.memo.set(declaration, byPlace);
    }
    if (byPlace.has(key)) return byPlace.get(key) ?? OPEN;
    const activeKey = `${this.idOf(declaration)}\0${key}`;
    // A fold reaching its own place again knows nothing more: open.
    if (this.active.has(activeKey)) return OPEN;
    this.active.add(activeKey);
    try {
      const read = readSynthesisExpression(synthesis.node[SYNTHESIZED_SCHEMA]);
      const model =
        "invalid" in read
          ? OPEN
          : this.evaluate(read.expression, { declaration, pointer, stack, document: synthesis.document });
      byPlace.set(key, model);
      return model;
    } finally {
      this.active.delete(activeKey);
    }
  }

  /** What `expression` yields for the annotated value at the top of `stack`. */
  evaluate(expression: SynthesisExpression, at: EvaluationSite): SynthesizedObject {
    switch (expression.op) {
      case "from":
        return this.from(expression.at, at);
      case "schema":
        return objectModelOf(expression.schema, at.document, this.host.shapesFor(at.declaration));
      case "pick":
        return pick(this.evaluate(expression.operand, at), this.names(expression.names, at));
      case "omit":
        return omit(this.evaluate(expression.operand, at), this.names(expression.names, at));
      case "add": {
        const operand = this.evaluate(expression.operand, at);
        const names = this.names(expression.name, at);
        // A name not known may be any member: the added one, or one the operand has.
        if (names === undefined) {
          const rest = unionOf([expression.schema, ...(operand.open ? [operand.rest] : [])]);
          const restDocument = sharedDocument([at.document, ...(operand.open ? [operand.restDocument] : [])]);
          return { ...withRest(true, rest, restDocument), properties: operand.properties, ...defsOf(operand) };
        }
        const properties = new Map(operand.properties);
        for (const name of names) properties.set(name, { schema: expression.schema, required: expression.required, document: at.document });
        return { ...withRest(operand.open, operand.rest, operand.restDocument), properties, ...defsOf(operand) };
      }
      case "stringify":
        return stringify(this.evaluate(expression.operand, at));
      case "mergePatch":
        return mergePatch(this.evaluate(expression.operand, at), this.host.shapesFor(at.declaration));
      case "merge":
        return merge(expression.operands.map((operand) => this.evaluate(operand, at)));
      case "either":
        return either(expression.operands.map((operand) => this.evaluate(operand, at)));
      case "cases": {
        for (const { when, then } of expression.cases) {
          const holds = this.holds(when, at);
          if (holds === undefined) return OPEN;
          if (holds) return this.evaluate(then, at);
        }
        return this.evaluate(expression.otherwise, at);
      }
    }
  }

  /** The value a relative pointer names within the declaration, with its
   *  place, or `crossed` when the pointer passes a reference slot. */
  private resolve(
    pointer: RelativePointer,
    at: EvaluationSite,
  ):
    | { readonly kind: "place"; readonly place: Place; readonly path: readonly string[]; readonly stack: readonly Place[] }
    | { readonly kind: "crossed"; readonly declaration: Record<string, any>; readonly rest: readonly string[] }
    | { readonly kind: "unknown" } {
    const start = at.stack.length - 1 - pointer.up;
    if (start < 0) return { kind: "unknown" };
    const shapes = this.host.shapesFor(at.declaration);
    let stack = at.stack.slice(0, start + 1);
    let path = at.pointer.slice(0, start);
    for (const [index, segment] of pointer.segments.entries()) {
      const place = stack[stack.length - 1]!;
      if (holdsSlot(place.layers) && place.value !== undefined && typeof place.value !== "string") {
        if (undecided(place.value)) return { kind: "unknown" };
        const next = this.declarationAt(place.value, at.declaration);
        if (!next) return { kind: "unknown" };
        return { kind: "crossed", declaration: next, rest: pointer.segments.slice(index) };
      }
      if (typeof place.value === "string" && holdsSlot(place.layers)) return { kind: "unknown" };
      const child = childOf(place, segment, shapes);
      if (!child) return { kind: "unknown" };
      stack = [...stack, child];
      path = [...path, segment];
    }
    return { kind: "place", place: stack[stack.length - 1]!, path, stack };
  }

  private from(pointer: RelativePointer, at: EvaluationSite): SynthesizedObject {
    const target = this.resolve(pointer, at);
    if (target.kind === "unknown") return OPEN;
    if (target.kind === "crossed") return this.fieldOf(target.declaration, target.rest);
    return this.landed(at.declaration, target.path, target.stack);
  }

  /** What a place stands for: a synthesizing node's fold, a type field's type,
   *  else the open object. */
  private landed(declaration: Record<string, any>, path: readonly string[], stack: readonly Place[]): SynthesizedObject {
    const place = stack[stack.length - 1]!;
    if (synthesisOf(place.layers)) return this.foldAt(declaration, path, stack) ?? OPEN;
    if (holdsSlot(place.layers) && place.value !== undefined && typeof place.value !== "string" && !undecided(place.value)) {
      const derived = this.referencedShape(place.value, declaration);
      if (derived) return derived;
      const type = this.host.typeSchemaOf(place.value, declaration);
      if (isSchema(type)) return objectModelOf(type, type, this.host.shapesFor(declaration));
    }
    return OPEN;
  }

  /** The field `rest` names in a declaration reached past a reference: a
   *  contract field read as the contract the declaration resolves to. */
  private fieldOf(declaration: Record<string, any>, rest: readonly string[]): SynthesizedObject {
    if (rest.length === 1 && (rest[0] === "inputType" || rest[0] === "outputType")) {
      const contract = this.host.contractOf(declaration, rest[0]);
      if (!contract || undecided(contract.value)) return OPEN;
      const derived = typeof contract.value === "string" ? undefined : this.referencedShape(contract.value, contract.holder);
      if (derived) return derived;
      const type = this.host.typeSchemaOf(contract.value, contract.holder);
      return isSchema(type) ? objectModelOf(type, type, this.host.shapesFor(contract.holder)) : OPEN;
    }
    const stack = this.walk(declaration, []);
    if (!stack) return OPEN;
    return this.from({ up: 0, segments: rest }, { declaration, pointer: [], stack, document: {} });
  }

  private names(names: SynthesisNames, at: EvaluationSite): readonly string[] | undefined {
    if ("literal" in names) return names.literal;
    const target = this.resolve(names.at, at);
    if (target.kind !== "place") return undefined;
    const value = target.place.value;
    if (value === undefined) return [];
    if (typeof value === "string") return [value];
    if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value as string[];
    return undefined;
  }

  /** Whether a case's test holds: true / false, or undefined where the value is
   *  not known before it runs. */
  private holds(when: SynthesisWhen, at: EvaluationSite): boolean | undefined {
    const target = this.resolve(when.at, at);
    if (target.kind === "crossed") return undefined;
    if (target.kind === "unknown") return when.absent ? undefined : false;
    const value = target.place.value;
    if (value === undefined) return when.absent;
    if (undecided(value)) return undefined;
    return when.equals.some((expected) => JSON.stringify(expected) === JSON.stringify(value));
  }
}

/** A place carrying an annotation: its pointer, the places leading to it (the
 *  last its own, `value` what it holds) and the annotated schema node. */
export interface AnnotatedPlace {
  readonly pointer: readonly string[];
  readonly stack: readonly Place[];
  readonly node: Schema;
  readonly document: Schema;
}

/** Where an expression is evaluated: the annotated value's declaration, its
 *  place there and the places leading to it, and the document its own
 *  `schema` operands resolve against. */
export interface EvaluationSite {
  readonly declaration: Record<string, any>;
  readonly pointer: readonly string[];
  readonly stack: readonly Place[];
  readonly document: Schema;
}

const hostSyntheses = new WeakMap<object, SchemaSynthesis>();

/** The fold a host shares across every reader asking it — one memo per host. */
export function schemaSynthesisFor(key: object, host: () => SynthesisHost): SchemaSynthesis {
  let synthesis = hostSyntheses.get(key);
  if (!synthesis) {
    synthesis = new SchemaSynthesis(host());
    hostSyntheses.set(key, synthesis);
  }
  return synthesis;
}
