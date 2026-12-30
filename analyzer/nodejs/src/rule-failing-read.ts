/**
 * Whether a rule's evaluation failed on data its own schema already refuses: a
 * rule may read a required field without guarding it, so where the read that
 * failed is of a required member the declaration leaves out, or lies at or
 * beneath a value its schema refuses, the schema finding is the report and the
 * rule is not blamed. Any other failure is the rule's own.
 *
 * Each read is judged in the declaration it lands in — the resource, a
 * referrer, or one a `resolve:` / `peers:` / `reachable:` / `coReferrers:`
 * binding reached — by that declaration's own kind.
 *
 * Browser-safe: no Node built-ins.
 */
import { childNodes, type CelNode } from "@telorun/cel";
import { EACH_SEGMENT, ELEMENT_SEGMENT, extractValueReadChains, INDEX_SEGMENT, PRESENCE_SEGMENT } from "@telorun/templating";
import { pointerSegments, type RuleAncestors } from "./resource-rule.js";
import { declarationIdentityOf, isBoundDeclaration } from "./rule-binding-marks.js";
import { mapChildren } from "./rule-condition.js";
import { resolveSchemaReference } from "./schema-reference.js";
import { SCALAR_KEYWORDS } from "./schema-judge.js";

type Schema = Record<string, any>;

/** What types a declaration a rule binds, by its own kind, and whether a
 *  node refuses a value by what it says of the value itself
 *  (`ValueComparison.keywords`), which the typing's owner asks its judge. */
export interface DeclarationTyping {
  schemaOf(declaration: Record<string, unknown>): { schema: Schema; module: string | undefined } | undefined;
  shapeOf(ref: string, module: string | undefined): { schema: Schema; module: string | undefined } | undefined;
  refusedByOwnKeywords(node: Schema, value: unknown): boolean;
  /** Whether a declaration of `kind`, as a binding spells it, declares a shape. */
  isType(kind: string): boolean;
}

/** A schema node with the document its local references resolve in, or several
 *  that hold together (`all`) or in the alternative (`any`). */
type Typed =
  | TypedNode
  | { readonly all: readonly Typed[] }
  | { readonly any: readonly Typed[] };

interface TypedNode {
  readonly node: Schema;
  readonly root: Schema;
  readonly module: string | undefined;
  /** The references followed to it in place, which a cycle of them repeats. */
  readonly via?: readonly Schema[];
}

/** One name a rule's condition reads. */
export interface RuleRoot {
  readonly value: unknown;
  /** What types it, where it is no declaration of its own. */
  readonly typed?: Typed;
  /** What types each element of a list that stands nowhere whole. */
  readonly element?: Typed;
  /** What types each element of such a list, one by one. */
  readonly elements?: readonly (Typed | undefined)[];
}

/** Any element of a list, any value of a map. */
const ANY = Symbol("any");

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

class ReadTyping {
  constructor(private readonly typing: DeclarationTyping) {}

  /** What types `value`: its own kind where it is a declaration, else what its
   *  holder says of it. */
  typed(value: unknown, held: Typed | undefined): Typed | undefined {
    if (!isObject(value) || (declarationIdentityOf(value) === undefined && !isBoundDeclaration(value))) return held;
    const found = this.typing.schemaOf(value);
    return found && { node: found.schema, root: found.schema, module: found.module };
  }

  member(typed: Typed | undefined, key: string | typeof ANY, holder: unknown): Typed | undefined {
    if (!typed) return undefined;
    if ("all" in typed) return together(typed.all.map((each) => this.member(each, key, holder)));
    if ("any" in typed) return this.either(typed.any, (each) => this.member(each, key, holder), holder);
    const { node, root, module } = typed;
    const own =
      (key !== ANY && isObject(node.properties) && Object.hasOwn(node.properties, key) ? node.properties[key] : undefined) ??
      (Array.isArray(holder) ? node.items : node.patternProperties === undefined ? node.additionalProperties : undefined);
    return together([
      isObject(own) ? { node: own as Schema, root, module } : undefined,
      ...this.conjuncts(typed, holder).map((each) => this.member(each, key, holder)),
      ...this.unions(typed).map((branches) => this.either(branches, (each) => this.member(each, key, holder), holder)),
    ]);
  }

  requires(typed: Typed | undefined, key: string, holder: unknown): boolean {
    if (!typed) return false;
    if ("all" in typed) return typed.all.some((each) => this.requires(each, key, holder));
    const every = (branches: readonly Typed[]) => {
      const admitted = branches.filter((each) => !this.excludes(each, holder));
      return admitted.length > 0 && admitted.every((each) => this.requires(each, key, holder));
    };
    if ("any" in typed) return every(typed.any);
    const { required, dependencies } = typed.node;
    const dependent = isObject(holder) && isObject(dependencies)
      ? Object.entries(dependencies).some(([name, needs]) => Array.isArray(needs) && needs.includes(key) && holds(holder, name))
      : false;
    return (
      (Array.isArray(required) && required.includes(key)) ||
      dependent ||
      this.conjuncts(typed, holder).some((each) => this.requires(each, key, holder)) ||
      this.unions(typed).some(every)
    );
  }

  /** Whether the schema refuses `value` itself; what it holds is not judged. */
  refuses(typed: Typed | undefined, value: unknown): boolean {
    if (!typed || value === undefined) return false;
    if ("all" in typed) return typed.all.some((each) => this.refuses(each, value));
    if ("any" in typed) return typed.any.length > 0 && typed.any.every((each) => this.refuses(each, value));
    return (
      this.typing.refusedByOwnKeywords(typed.node, value) ||
      this.conjuncts(typed, value).some((each) => this.refuses(each, value)) ||
      this.unions(typed).some((branches) => branches.length > 0 && branches.every((each) => this.refuses(each, value)))
    );
  }

  private either(branches: readonly Typed[], of: (each: Typed) => Typed | undefined, holder: unknown): Typed | undefined {
    const found = branches.filter((each) => !this.excludes(each, holder)).map(of);
    // A branch saying nothing leaves the member open.
    return found.length === 0 || found.some((each) => each === undefined) ? undefined : { any: found as Typed[] };
  }

  /** Whether `value` cannot be what a union branch describes: refused itself,
   *  or holding a plain member the branch refuses. */
  private excludes(branch: Typed, value: unknown): boolean {
    return this.refuses(branch, value) || (isObject(value) && Object.entries(value).some(([key, held]) => isPlain(held) && this.refuses(this.declared(branch, key), held)));
  }

  /** What a branch's own `properties` say of a member. */
  private declared(typed: Typed, key: string): Typed | undefined {
    if (!("node" in typed) || !isObject(typed.node.properties) || !Object.hasOwn(typed.node.properties, key)) return undefined;
    const own = typed.node.properties[key];
    return isObject(own) ? { node: own as Schema, root: typed.root, module: typed.module } : undefined;
  }

  /**
   * Whether `holder` meets the condition of an `if`, or undefined where what is
   * bound of it does not say: a rule binds the members its conditions read, so
   * one that is absent here says nothing, and one that is no plain value may
   * stand for what an author wrote another way.
   */
  private meets(condition: unknown, typed: TypedNode, holder: unknown): boolean | undefined {
    if (typeof condition === "boolean") return condition;
    if (!isObject(condition) || !isObject(holder)) return undefined;
    const branch: TypedNode = { node: condition as Schema, root: typed.root, module: typed.module };
    if (this.excludes(branch, holder)) return false;
    if (Object.keys(condition).some((key) => !DECIDED_IF_KEYWORDS.has(key))) return undefined;
    const named = new Set([
      ...Object.keys(isObject(condition.properties) ? condition.properties : {}),
      ...(Array.isArray(condition.required) ? (condition.required as string[]) : []),
    ]);
    for (const name of named) {
      if (!holds(holder, name)) return undefined;
      const said = isObject(condition.properties) ? condition.properties[name] : undefined;
      if (said !== undefined && (!isObject(said) || !isPlain(holder[name]) || !onlyOwnKeywords(said as Schema))) return undefined;
    }
    return true;
  }

  private conjuncts(typed: TypedNode, holder: unknown): Typed[] {
    const out: Typed[] = [];
    const { node, root, module, via = [] } = typed;
    if (typeof node.$ref === "string") {
      let targetModule = module;
      const target = resolveSchemaReference(node.$ref, root, (id) => {
        const shape = this.typing.shapeOf(id, module);
        if (shape) targetModule = shape.module;
        return shape?.schema;
      });
      if (target && !via.includes(target.node as Schema)) {
        out.push({
          node: target.node as Schema,
          root: target.document as Schema,
          module: targetModule,
          via: [...via, target.node as Schema],
        });
      }
    }
    const at = (schema: unknown): TypedNode[] => (isObject(schema) ? [{ ...typed, node: schema as Schema }] : []);
    if (node.if !== undefined) {
      const met = this.meets(node.if, typed, holder);
      const branches = [...at(node.then), ...at(node.else)];
      if (met === undefined) {
        if (branches.length === 2) out.push({ any: branches });
      } else out.push(...at(met ? node.then : node.else));
    }
    if (isObject(node.dependencies) && isObject(holder)) {
      for (const [name, needs] of Object.entries(node.dependencies)) if (holds(holder, name)) out.push(...at(needs));
    }
    if (Array.isArray(node.allOf)) for (const each of node.allOf) if (isObject(each)) out.push({ ...typed, node: each as Schema });
    return out;
  }

  private unions(typed: TypedNode): Typed[][] {
    return (["anyOf", "oneOf"] as const).flatMap((key) =>
      Array.isArray(typed.node[key])
        ? [(typed.node[key] as unknown[]).filter(isObject).map((each) => ({ ...typed, node: each as Schema }))]
        : [],
    );
  }
}

function together(parts: readonly (Typed | undefined)[]): Typed | undefined {
  const held = parts.filter((each): each is Typed => each !== undefined);
  return held.length === 0 ? undefined : held.length === 1 ? held[0] : { all: held };
}

/** What an `if` may be decided on, from the members a rule binds. */
const DECIDED_IF_KEYWORDS = new Set(["type", "properties", "required"]);

function isPlain(value: unknown): boolean {
  return value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function holds(holder: Record<string, unknown>, name: string): boolean {
  return Object.hasOwn(holder, name) && holder[name] !== undefined;
}

/** Whether a node says nothing of a plain value but what is validated here. */
function onlyOwnKeywords(node: Schema): boolean {
  return Object.keys(node).every((key) => (SCALAR_KEYWORDS as readonly string[]).includes(key) || key === "title" || key === "description");
}

function sameRange(node: CelNode, range: CelNode["range"]): boolean {
  return node.range[0] === range[0] && node.range[1] === range[1];
}

function nodeAt(root: CelNode, range: CelNode["range"]): CelNode | undefined {
  if (sameRange(root, range)) return root;
  for (const child of childNodes(root)) {
    const found = nodeAt(child, range);
    if (found) return found;
  }
  return undefined;
}

/** A field no condition spells, marking a node among its tree's reads. */
const MARK = "@telo:read";

function replaced(node: CelNode, target: CelNode): CelNode {
  if (node === target) return { kind: "select", operand: node, field: MARK, range: node.range } as CelNode;
  return mapChildren(node, (child) => replaced(child, target));
}

/** What `target` reads, a comprehension's variable followed to its range. */
function chainsOf(root: CelNode, target: CelNode): string[][] {
  return extractValueReadChains(replaced(root, target)).flatMap((chain) => {
    const at = chain.indexOf(MARK);
    return at === -1 ? [] : [chain.slice(0, at)];
  });
}

type Landing = "holds" | "refused" | "absent";

/** Where a chain of reads lands, in every element it passes: `absent` where a
 *  member is missing (or its holder holds none) and the schema admits that. */
function landings(chain: readonly string[], root: RuleRoot, typing: ReadTyping): Landing[] {
  const out: Landing[] = [];
  const visit = (value: unknown, held: Typed | undefined, at: number, refusedAbove: boolean): void => {
    const typed = typing.typed(value, held);
    const refused = refusedAbove || typing.refuses(typed, value);
    const segment = chain[at];
    if (segment === undefined || segment === PRESENCE_SEGMENT || segment === ELEMENT_SEGMENT) {
      out.push(refused ? "refused" : "holds");
      return;
    }
    if (segment === EACH_SEGMENT || segment === INDEX_SEGMENT) {
      const elements = Array.isArray(value) ? value : isObject(value) ? Object.values(value) : undefined;
      if (!elements || (elements.length === 0 && segment === INDEX_SEGMENT)) {
        out.push(refused ? "refused" : "absent");
        return;
      }
      const element = typing.member(typed, ANY, value) ?? (at === 1 ? root.element : undefined);
      elements.forEach((each, i) => visit(each, at === 1 && root.elements ? root.elements[i] : element, at + 1, refused));
      return;
    }
    if (!isObject(value) || !Object.hasOwn(value, segment) || value[segment] === undefined) {
      out.push(refused || typing.requires(typed, segment, value) ? "refused" : "absent");
      return;
    }
    visit(value[segment], typing.member(typed, segment, value), at + 1, refused);
  };
  visit(root.value, root.typed, 1, false);
  return out;
}

/**
 * Whether evaluating a rule's condition failed on a read of what its
 * declaration's schema refuses, asked for each element the rule judges. What a
 * read finds in a value every element is judged beside — the resource, a
 * binding, the group of several elements — is settled once for the condition; only what stands at the element
 * itself is read for each.
 */
export class RefusedDataReader {
  private readonly typing: ReadTyping;
  private readonly settled = new Map<string, WeakMap<object, { readonly root: RuleRoot; readonly found: Landing[] }>>();

  constructor(
    private readonly condition: CelNode,
    declarations: DeclarationTyping,
  ) {
    this.typing = new ReadTyping(declarations);
  }

  failedOnRefusedData(error: unknown, roots: Readonly<Record<string, RuleRoot>>): boolean {
    const { code, range } = (error ?? {}) as { code?: unknown; range?: CelNode["range"] };
    if (typeof code !== "string" || !range) return false;
    const node = nodeAt(this.condition, range);
    if (!node) return false;
    const landingsOf = (read: CelNode) => chainsOf(this.condition, read).map((chain) => this.landings(chain, roots));
    if (code === "no_such_key") {
      // One of the missing members is the one that failed, so each must be the schema's.
      const missing = landingsOf(node).flat().filter((each) => each !== "holds");
      return missing.length > 0 && missing.every((each) => each === "refused");
    }
    // A value the operation was handed: in every element a comprehension passes,
    // since which one failed is not known.
    return [node, ...handedTo(node, roots)].some((read) =>
      landingsOf(read).some((each) => each.length > 0 && each.every((landing) => landing === "refused")),
    );
  }

  private landings(chain: readonly string[], roots: Readonly<Record<string, RuleRoot>>): readonly Landing[] {
    const root = Object.hasOwn(roots, chain[0]!) ? roots[chain[0]!]! : undefined;
    if (!root) return [];
    const { value } = root;
    if (value === null || typeof value !== "object") return landings(chain, root, this.typing);
    const key = JSON.stringify(chain);
    let byValue = this.settled.get(key);
    if (!byValue) this.settled.set(key, (byValue = new WeakMap()));
    const known = byValue.get(value);
    if (known && sameRoot(known.root, root)) return known.found;
    const found = landings(chain, root, this.typing);
    byValue.set(value, { root, found });
    return found;
  }
}

/** Whether two bindings are of one value, typed alike. */
function sameRoot(a: RuleRoot, b: RuleRoot): boolean {
  return a.value === b.value && a.typed === b.typed && a.element === b.element && a.elements === b.elements;
}

/** Every node whose value is certainly part of what `node` was handed: not a
 *  branch that may not have been taken, and not a comprehension's body. */
function handedTo(node: CelNode, roots: Readonly<Record<string, RuleRoot>>): CelNode[] {
  const through = (children: readonly CelNode[]) => children.flatMap((child) => [child, ...handedTo(child, roots)]);
  switch (node.kind) {
    case "conditional":
      return [];
    case "binary":
      return node.operator === "&&" || node.operator === "||" ? [] : through([node.left, node.right]);
    case "receiverCall": {
      const variable = node.args[0];
      const macro = variable?.kind === "ident" && !Object.hasOwn(roots, variable.name);
      return through(macro ? [node.receiver] : [node.receiver, ...node.args]);
    }
    case "call":
      // A presence test is handed no value.
      return node.name === "has" ? [] : through(node.args);
    default:
      return through(childNodes(node));
  }
}

/** What types each element of the collection `pointer` names in a bound
 *  declaration. */
export function typedElementAt(declaration: unknown, pointer: string, declarations: DeclarationTyping): Typed | undefined {
  const segments = pointerSegments(pointer);
  if (!segments) return undefined;
  const typing = new ReadTyping(declarations);
  let value = declaration;
  let typed = typing.typed(value, undefined);
  for (const segment of segments) {
    typed = typing.member(typed, segment, value);
    value = isObject(value) ? value[segment] : undefined;
    typed = typing.typed(value, typed);
  }
  return typing.member(typed, ANY, value ?? []);
}

/** What types each object around an element of a rule's collection in `self`. */
export function typedAncestors(self: unknown, ancestors: RuleAncestors, declarations: DeclarationTyping): (Typed | undefined)[] {
  return ancestors.values.map((value, i) => typedWithin(self, ancestors.paths[i]!, value, declarations));
}

/** What types `subject`, which stands at `path` in `self`. */
export function typedWithin(self: unknown, path: string, subject: unknown, declarations: DeclarationTyping): Typed | undefined {
  const typing = new ReadTyping(declarations);
  const find = (value: unknown, held: Typed | undefined, rest: string): { typed: Typed | undefined } | undefined => {
    const typed = typing.typed(value, held);
    if (rest === "") return value === subject ? { typed } : undefined;
    const into = (key: string | number, after: string) =>
      find((value as Record<string, unknown>)[key], typing.member(typed, typeof key === "number" ? ANY : key, value), after);
    if (Array.isArray(value)) {
      const index = /^\[(\d+)\]/.exec(rest);
      return index ? into(Number(index[1]), rest.slice(index[0].length)) : undefined;
    }
    if (!isObject(value)) return undefined;
    const named = rest.startsWith(".") ? rest.slice(1) : rest;
    for (const key of Object.keys(value)) {
      if (!named.startsWith(key)) continue;
      const after = named.slice(key.length);
      if (after !== "" && after[0] !== "." && after[0] !== "[") continue;
      const found = into(key, after);
      if (found) return found;
    }
    return undefined;
  };
  return find(self, undefined, path)?.typed;
}
