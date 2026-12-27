/**
 * `x-telo-context-withheld: "<reason>"` — a node of an `x-telo-context`, a
 * binding or a member beneath one, that is NAMED at the site but holds no value
 * there. Any expression reading it is refused — a null test, `has()` and an
 * accessor chain included: a withheld binding is `CEL_UNKNOWN_IDENTIFIER`, a
 * withheld member `CEL_UNKNOWN_FIELD`, each saying why.
 *
 * It travels through `x-telo-context-from-referrer` like any other typing: the
 * referrer's node replaces the annotated node's keywords, mark included, so a
 * pane placed in a composite's region inherits the composite's refusal of
 * `request`, and the message names the referrer that withholds it.
 *
 * Beside `x-telo-context-from-referrer` it is the node's own reading, kept
 * wherever no referrer types it: typed where a referrer's scope holds the path,
 * withheld — naming that referrer — where it lacks it, and withheld where
 * nothing references the resource. Beside `x-telo-context-ref-from` it is kept
 * where no alternative of the path names anything, and dropped wherever one
 * does — the node then typed from what it names, or by its own keywords.
 *
 * Written on a binding beside `x-telo-context-eval`, `x-telo-context-from-
 * referrer`, `x-telo-context-partial`, `title` and `description` only — beside
 * `x-telo-context-ref-from` also the JSON Schema keywords of the node's own
 * reading — or in a `$defs` entry a binding names by `$ref`, read as if written
 * on the binding (the context reader follows that `$ref`). This file is the one
 * reader of the value and its strict half.
 *
 * On the `additionalProperties` of an `x-telo-context` it is about every root
 * the region does not declare (`context-undeclared-roots.ts`).
 *
 * Browser-safe: no Node built-ins.
 */
import { CONTEXT_EVAL } from "./context-eval.js";
import { CONTEXT_FROM_REFERRER } from "./context-from-referrer.js";
import { CONTEXT_PARTIAL } from "./context-partial.js";
import { CONTEXT_REF_FROM } from "./context-ref-from.js";
import { schemaReferenceParts } from "./schema-reference.js";

export const CONTEXT_WITHHELD = "x-telo-context-withheld";

/** Marks a node withheld by where the resource stands, beside its reason: by
 *  what calls it (`call`), by a barrier on the way to it (`barrier`), by a
 *  holder handing no such root on at the site's eval mode (`mode`), by a place
 *  on the way binding none and handing none on (`lacking`), or by a chain of
 *  placements ending with none (`placement`). Never written by an author. */
export const WITHHELD_BY = "xTeloWithheldBy";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema =>
  !!node && typeof node === "object" && !Array.isArray(node);

/** The keys a withheld node may carry beside the mark. */
const BESIDE: ReadonlySet<string> = new Set([
  CONTEXT_WITHHELD,
  CONTEXT_EVAL,
  CONTEXT_FROM_REFERRER,
  CONTEXT_PARTIAL,
  WITHHELD_BY,
  "title",
  "description",
]);

/** Why `node` is withheld, or undefined. A node `withNull` wrapped
 *  (`{ anyOf: [node, { type: null }] }`) is still the node it wraps. */
export function withheldReason(node: unknown): string | undefined {
  if (!isSchema(node)) return undefined;
  const value = node[CONTEXT_WITHHELD];
  if (typeof value === "string" && value.trim() !== "") return value;
  if (Array.isArray(node.anyOf)) {
    for (const branch of node.anyOf) {
      const reason = withheldReason(branch);
      if (reason !== undefined) return reason;
    }
  }
  return undefined;
}

/** `node` as a withheld node reads: the mark and the keys allowed beside it,
 *  never a type — every read of it is refused once, by the mark. */
export function withheldOnly(node: Schema): Schema {
  return Object.fromEntries(Object.entries(node).filter(([key]) => BESIDE.has(key)));
}

/** One withheld node of a context: its location — the binding, then each
 *  member through `properties` — and why. */
export interface WithheldNode {
  readonly location: readonly string[];
  readonly reason: string;
  /** Set where no region declares it withheld: what the resource's place does
   *  ({@link WITHHELD_BY}). */
  readonly by?: "call" | "barrier" | "mode" | "placement" | "lacking";
}

/** What of its place withholds `node`, or one it wraps: nothing, for one a
 *  region declares withheld. */
export function withheldBy(node: unknown): WithheldNode["by"] {
  if (!isSchema(node)) return undefined;
  if (node[WITHHELD_BY] !== undefined) return node[WITHHELD_BY];
  return Array.isArray(node.anyOf) ? node.anyOf.map(withheldBy).find((by) => by !== undefined) : undefined;
}

/** Every withheld node of a resolved context, outermost first; nothing beneath
 *  a withheld node is read. `names`, when given, are the only bindings read —
 *  the ones the site's regions declare, so the kernel globals merged beside
 *  them, which no region marks, are not walked at every site. */
export function withheldNodes(
  context: Schema | null | undefined,
  names?: Iterable<string>,
): WithheldNode[] {
  const out: WithheldNode[] = [];
  const visit = (node: unknown, location: readonly string[]): void => {
    if (!isSchema(node)) return;
    const reason = withheldReason(node);
    if (reason !== undefined) {
      const by = withheldBy(node);
      out.push({ location, reason, ...(by ? { by } : {}) });
      return;
    }
    if (!isSchema(node.properties)) return;
    for (const [key, child] of Object.entries(node.properties as Schema)) visit(child, [...location, key]);
  };
  const properties = context?.properties;
  if (!isSchema(properties)) return out;
  for (const name of names ?? Object.keys(properties)) {
    if (Object.prototype.hasOwnProperty.call(properties, name)) visit(properties[name], [name]);
  }
  return out;
}

/** The withheld node a chain of member names reads — the first of `chain`'s
 *  prefixes that is one — or undefined. */
export function withheldOnChain(
  withheld: readonly WithheldNode[],
  chain: readonly string[],
): WithheldNode | undefined {
  return withheld.find(
    (node) => node.location.length <= chain.length && node.location.every((step, i) => chain[i] === step),
  );
}

/**
 * The refusal of a read of `node`: `'<name>' is not available here — <holder>
 * withholds it: <reason>` where a referrer gave the node its reading — its own
 * mark, where the referrer's scope lacks the path — `'<name>' is not available
 * here: <reason>` where nothing references the resource or the site's own
 * region declares it.
 */
export function withheldMessage(node: WithheldNode, holder: string | undefined): string {
  const name = node.location.join(".");
  return holder === undefined
    ? `'${name}' is not available here: ${node.reason}`
    : `'${name}' is not available here — ${holder} withholds it: ${node.reason}`;
}

/**
 * `context` — an `x-telo-context` as written — with each binding or member, and
 * its `additionalProperties`, whose `$ref` names a withheld node read as that node, the binding's own keys
 * kept over it, so the mark is in the context wherever it is read. `resolve`
 * follows a `$ref` from the document the context is written in. Copied only on
 * the way to a rewritten node; `context` itself where none is.
 */
export function withWithheldReferencesRead(
  context: Schema,
  resolve: (ref: string) => unknown,
): Schema {
  const read = (node: unknown): unknown => {
    if (!isSchema(node)) return node;
    if (typeof node.$ref === "string" && namesDefinitionsEntry(node.$ref)) {
      const target = resolve(node.$ref);
      if (withheldReason(target) !== undefined && isSchema(target)) {
        const { $ref: _ref, ...own } = node;
        return { ...target, ...own };
      }
    }
    if (!isSchema(node.properties)) return node;
    let properties: Schema | undefined;
    for (const [key, child] of Object.entries(node.properties as Schema)) {
      const next = read(child);
      if (next !== child) (properties ??= { ...(node.properties as Schema) })[key] = next;
    }
    return properties ? { ...node, properties } : node;
  };
  const undeclared = isSchema(context.additionalProperties) ? read(context.additionalProperties) : context.additionalProperties;
  const readContext = undeclared === context.additionalProperties ? context : { ...context, additionalProperties: undeclared };
  if (!isSchema(context.properties)) return readContext;
  let properties: Schema | undefined;
  for (const [name, binding] of Object.entries(context.properties as Schema)) {
    const next = read(binding);
    if (next !== binding) (properties ??= { ...(context.properties as Schema) })[name] = next;
  }
  return properties ? { ...readContext, properties } : readContext;
}

/** Whether `ref` points at an entry of a document's `$defs` / `definitions` —
 *  the one place outside a binding the mark may be written — so a reference
 *  naming a whole shape, which is a type, is never read for one. */
function namesDefinitionsEntry(ref: string): boolean {
  return /^#\/(\$defs|definitions)\/[^/]+$/.test(schemaReferenceParts(ref).pointer);
}

export type WithheldProblem =
  | { readonly code: "SCHEMA_VIOLATION"; readonly message: string }
  | { readonly code: "CONTEXT_WITHHELD_INVALID"; readonly message: string };

/**
 * Why the mark on `node` is malformed or misplaced, or undefined. `where` names
 * it as the diagnostic does; `placed` says the node is a binding, a member
 * beneath one, the `additionalProperties` of an `x-telo-context`, or a `$defs`
 * entry one of them may name.
 */
export function withheldProblem(node: Schema, where: string, placed: boolean): WithheldProblem | undefined {
  const value = node[CONTEXT_WITHHELD];
  if (typeof value !== "string" || value.trim() === "") {
    return {
      code: "SCHEMA_VIOLATION",
      message: `'${where}' says why the binding holds no value here, as a sentence; it must be a non-empty string.`,
    };
  }
  if (!placed) {
    return {
      code: "CONTEXT_WITHHELD_INVALID",
      message:
        `'${where}' is read only on a binding — a property of an 'x-telo-context' — or a member beneath ` +
        `one, or on the 'additionalProperties' of an 'x-telo-context', so here it withholds nothing.`,
    };
  }
  if (CONTEXT_REF_FROM in node) {
    if (CONTEXT_FROM_REFERRER in node) {
      return {
        code: "CONTEXT_WITHHELD_INVALID",
        message:
          `'${where}' is the node's reading where nothing types it, and both '${CONTEXT_FROM_REFERRER}' and ` +
          `'${CONTEXT_REF_FROM}' beside it type it; keep one.`,
      };
    }
    // Typed from what the path names, or by its own keywords where it names a
    // declaration holding nothing there; withheld where it names nothing.
    const typing = Object.keys(node).find((key) => key.startsWith("x-telo-") && !BESIDE.has(key) && key !== CONTEXT_REF_FROM);
    return typing === undefined ? undefined : besideProblem(where, typing, true);
  }
  const beside = Object.keys(node).find((key) => !BESIDE.has(key));
  return beside === undefined ? undefined : besideProblem(where, beside, false);
}

function besideProblem(where: string, beside: string, refFrom: boolean): WithheldProblem {
  return {
    code: "CONTEXT_WITHHELD_INVALID",
    message:
      `'${where}' says the node holds no value here, so '${beside}' beside it types nothing; keep only ` +
      `'${CONTEXT_EVAL}', '${CONTEXT_FROM_REFERRER}', '${CONTEXT_PARTIAL}', 'title' and 'description' beside it` +
      (refFrom ? `, and beside '${CONTEXT_REF_FROM}' the keywords of the node's own reading.` : "."),
  };
}
