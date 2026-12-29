/**
 * `x-telo-idempotent-input: true | { enum, defaultAt? }` — the annotation's
 * single reader; `defaultAt` is one pointer or an ordered list of them.
 *
 * ```yaml
 * inputType:
 *   properties:
 *     requestKey: { type: string, x-telo-idempotent-input: true }
 *     verb: { type: string, x-telo-idempotent-input: { enum: [READ, REPLACE], defaultAt: [/defaults/verb, /verb] } }
 * ```
 *
 * On a member of a kind's input contract: supplying it discharges the kind's
 * `repeated` violation (`x-telo-violates-zone`). `true` — any stable value does,
 * as a provider's own key does. `{ enum }` — a literal the list holds does, as a
 * safe method does; `defaultAt` names the configuration fields a call leaving the
 * member out falls back to, highest precedence first: distinct RFC 6901 pointers
 * from the callee's root, a single one written alone. The controller must fall
 * back in the same order. A member with a `default:` of its own takes none: that
 * default is in the call before the controller sees it.
 *
 * It sits on a top-level member of the contract, or on a member of the items of
 * a top-level list; anywhere else it is read by nothing and clears nothing. A
 * holder whose slot declares `idempotent` marks its own key the same way, which
 * decides whether that slot ends a redelivery region.
 *
 * Lenient here, the `ref-slot.ts` precedent: a malformed value reads as no mark,
 * and {@link idempotentInputProblems} / {@link idempotentContractProblems} are the
 * strict half.
 *
 * It names no kind. Browser-safe: no Node built-ins.
 */
import { resolveRefIn, type ExternalSchemaResolver } from "./schema-compat.js";
import { forEachSubschema, pointerTargets, type KindPointerReach } from "./known-values.js";
import { pointerSegments } from "./text-slot.js";
import { renderValuePath, type ValuePath } from "./value-schema-walk.js";

export const IDEMPOTENT_INPUT_ANNOTATION = "x-telo-idempotent-input";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

/** The annotation, read. */
export interface IdempotentInputMark {
  /** The literals that discharge the violation; absent, any stable value does. */
  readonly values?: readonly (string | number | boolean)[];
  /** Where the callee keeps the value a call leaving the member out sends, each
   *  place's segments, highest precedence first. */
  readonly defaultAt?: readonly (readonly string[])[];
}

/** A marked member of an input contract. */
export interface IdempotentInput {
  /** The top-level member: the marked one, or the list whose items hold it. */
  readonly member: string;
  /** The marked member of each item, for a mark on a list's items. */
  readonly item?: string;
  readonly mark: IdempotentInputMark;
}

const MARK_KEYS: readonly string[] = ["enum", "defaultAt"];

const isScalar = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** The annotation as written on a node, or undefined when it is malformed. */
export function readIdempotentInput(raw: unknown): IdempotentInputMark | undefined {
  if (raw === true) return {};
  if (!isSchema(raw) || Object.keys(raw).some((key) => !MARK_KEYS.includes(key))) return undefined;
  if (!Array.isArray(raw.enum) || raw.enum.length === 0 || !raw.enum.every(isScalar)) return undefined;
  if (raw.defaultAt === undefined) return { values: raw.enum };
  if (defaultAtProblem(raw.defaultAt) !== undefined) return undefined;
  return { values: raw.enum, defaultAt: placesOf(raw.defaultAt).map((place) => pointerOf(place)!) };
}

/** `defaultAt` as a list: one pointer is a list of one. */
const placesOf = (raw: unknown): readonly unknown[] => (Array.isArray(raw) ? raw : [raw]);

/** What is wrong with a `defaultAt`, or undefined when nothing is. */
function defaultAtProblem(raw: unknown): string | undefined {
  const places = placesOf(raw);
  if (places.length === 0) return "has an empty 'defaultAt', which names no place";
  if (!places.every((place) => pointerOf(place))) {
    return "has a 'defaultAt' that is no JSON Pointer naming a member of the resource ('/defaults/verb'), nor a list of them";
  }
  const repeated = places.find((place, index) => places.indexOf(place) !== index);
  return repeated === undefined ? undefined : `names '${String(repeated)}' twice in its 'defaultAt'`;
}

/** A non-empty RFC 6901 pointer's segments, or undefined. */
function pointerOf(raw: unknown): string[] | undefined {
  return typeof raw === "string" && raw !== "" ? pointerSegments(raw) : undefined;
}

/** The nodes `node` is, each with the document its local references resolve
 *  against: itself, what its `$ref` names and its `allOf` parts — never a
 *  union's branch, which one value need not match. */
function partsOf(node: unknown, root: Schema, external: ExternalSchemaResolver | undefined): Array<{ node: Schema; root: Schema }> {
  const out: Array<{ node: Schema; root: Schema }> = [];
  const seen = new Set<object>();
  const visit = (each: unknown, document: Schema): void => {
    if (!isSchema(each) || seen.has(each)) return;
    seen.add(each);
    out.push({ node: each, root: document });
    if (typeof each.$ref === "string") {
      const target = resolveRefIn(each, document, external);
      if (target.schema !== each) visit(target.schema, target.root);
    }
    if (Array.isArray(each.allOf)) for (const part of each.allOf) visit(part, document);
  };
  visit(node, root);
  return out;
}

/** The top-level members an object schema declares, each with the nodes it is. */
export function membersOf(node: unknown, root: Schema, external: ExternalSchemaResolver | undefined): Map<string, Array<{ node: Schema; root: Schema }>> {
  const out = new Map<string, Array<{ node: Schema; root: Schema }>>();
  for (const part of partsOf(node, root, external)) {
    if (!isSchema(part.node.properties)) continue;
    for (const [name, child] of Object.entries(part.node.properties as Schema)) {
      out.set(name, [...(out.get(name) ?? []), ...partsOf(child, part.root, external)]);
    }
  }
  return out;
}

/** A marked member with the nodes it is, and the one writing the mark. */
interface MarkedMember extends IdempotentInput {
  readonly parts: readonly { readonly node: Schema }[];
  readonly at: Schema;
}

const markOf = (parts: readonly { node: Schema }[]): Pick<MarkedMember, "mark" | "parts" | "at"> | undefined => {
  for (const { node } of parts) {
    const mark = readIdempotentInput(node[IDEMPOTENT_INPUT_ANNOTATION]);
    if (mark) return { mark, parts, at: node };
  }
  return undefined;
};

function markedMembers(contract: unknown, external: ExternalSchemaResolver | undefined): MarkedMember[] {
  if (!isSchema(contract)) return [];
  const out: MarkedMember[] = [];
  for (const [member, parts] of membersOf(contract, contract, external)) {
    const marked = markOf(parts);
    if (marked) out.push({ member, ...marked });
    for (const part of parts) {
      if (!isSchema(part.node.items)) continue;
      for (const [item, itemParts] of membersOf(part.node.items, part.root, external)) {
        const markedItem = markOf(itemParts);
        if (markedItem && !out.some((each) => each.member === member && each.item === item)) out.push({ member, item, ...markedItem });
      }
    }
  }
  return out;
}

/** Every marked member of an input contract, in the order the contract declares
 *  them. */
export function idempotentInputsOf(contract: unknown, external?: ExternalSchemaResolver): IdempotentInput[] {
  return markedMembers(contract, external).map(({ member, item, mark }) => ({ member, ...(item === undefined ? {} : { item }), mark }));
}

/** The marks of a contract, and whether every shape it names was read: where one
 *  was not, it may mark a member too. */
export interface IdempotentContract {
  readonly inputs: readonly IdempotentInput[];
  readonly whole: boolean;
}

export function idempotentContractOf(contract: unknown, external?: ExternalSchemaResolver): IdempotentContract {
  let whole = true;
  const inputs = idempotentInputsOf(contract, (ref) => {
    const found = external?.(ref);
    if (!found) whole = false;
    return found;
  });
  return { inputs, whole };
}

const BESIDE_DEFAULT =
  "has a 'defaultAt' on a member with a 'default:' of its own, which decides before any place it names: keep one of the two";

/** Why the annotation on `node` is malformed, or undefined when it is not. */
export function idempotentInputProblem(node: Schema, where: string): string | undefined {
  const raw = node[IDEMPOTENT_INPUT_ANNOTATION];
  const read = readIdempotentInput(raw);
  if (read) return read.defaultAt && node.default !== undefined ? `'${where}' ${BESIDE_DEFAULT}.` : undefined;
  const shape = "`x-telo-idempotent-input` is `true` or `{ enum, defaultAt? }`";
  if (!isSchema(raw)) return `'${where}' marks nothing: ${shape}.`;
  const other = Object.keys(raw).find((key) => !MARK_KEYS.includes(key));
  if (other !== undefined) return `'${where}' declares '${other}', which it does not take: ${shape}.`;
  if (raw.enum === undefined) return `'${where}' declares no 'enum': ${shape}.`;
  if (!Array.isArray(raw.enum)) return `'${where}' has an 'enum' that is not a list: ${shape}.`;
  if (raw.enum.length === 0) return `'${where}' has an empty 'enum', which no value satisfies: ${shape}.`;
  if (!raw.enum.every(isScalar)) return `'${where}' has an 'enum' holding something other than strings, numbers and booleans: ${shape}.`;
  return `'${where}' ${defaultAtProblem(raw.defaultAt)}: ${shape}.`;
}

/** A misuse of the annotation, where it is written from the document root. */
export interface IdempotentInputProblem {
  readonly path: string;
  readonly message: string;
}

/** Every malformed annotation in `schema`, written at `at` of its document. */
export function idempotentInputProblems(schema: unknown, at: ValuePath): IdempotentInputProblem[] {
  const out: IdempotentInputProblem[] = [];
  markPlaces(schema, at, (node, where) => {
    const message = idempotentInputProblem(node, where);
    if (message) out.push({ path: where, message });
  });
  return out;
}

/** Each node of `schema` writing the annotation, with where it is written. */
function markPlaces(schema: unknown, at: ValuePath, found: (node: Schema, where: string) => void): void {
  const seen = new Set<object>();
  const visit = (node: unknown, path: ValuePath): void => {
    if (!isSchema(node) || seen.has(node)) return;
    seen.add(node);
    if (IDEMPOTENT_INPUT_ANNOTATION in node) found(node, renderValuePath([...path, IDEMPOTENT_INPUT_ANNOTATION]));
    forEachSubschema(node, (child, keys) => visit(child, [...path, ...keys]));
  };
  visit(schema, at);
}

/**
 * What is wrong with the marks of the input contract a kind declares or takes,
 * beside the form of each one written in it ({@link idempotentInputProblems}): a
 * `defaultAt` on a member whose `default:` another part of it declares, and one
 * naming no member the kind's own schema declares, a reference slot never
 * crossed. A mark is reported where it is written in the contract at `at`, and
 * one a named shape writes at `at` itself: the shape knows no kind.
 */
export function idempotentContractProblems(
  contract: unknown,
  at: ValuePath,
  external: ExternalSchemaResolver | undefined,
  reach?: KindPointerReach,
): IdempotentInputProblem[] {
  const places = new Map<Schema, string>();
  markPlaces(contract, at, (node, where) => places.set(node, where));
  const out: IdempotentInputProblem[] = [];
  for (const { member, item, mark, parts, at: node } of markedMembers(contract, external)) {
    if (!mark.defaultAt) continue;
    const path = places.get(node) ?? renderValuePath(at);
    const what = places.has(node) ? `'${path}'` : `The mark on '${item === undefined ? member : `${member}[].${item}`}' of '${path}'`;
    if (node.default === undefined && parts.some((part) => part.node.default !== undefined)) {
      out.push({ path, message: `${what} ${BESIDE_DEFAULT}.` });
    }
    if (!reach) continue;
    placesOf((node[IDEMPOTENT_INPUT_ANNOTATION] as Schema).defaultAt).forEach((pointer, index) => {
      if (pointerTargets(mark.defaultAt![index]!, reach, external, false)?.length === 0) {
        out.push({
          path,
          message:
            `${what} has a 'defaultAt' naming '${String(pointer)}', which no member the kind's 'schema:' declares: ` +
            "declare the field the controller falls back to, or name another.",
        });
      }
    });
  }
  return out;
}
