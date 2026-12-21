/**
 * Typing the macros — the constructs that are written as calls and are not functions.
 *
 * A macro binds a name, or inspects the shape of its argument, so it cannot be a
 * registered signature: `xs.map(i, i + 1)` has no argument type for `i`, and `has(a.b)`
 * is about whether `b` is there rather than about its value. The parser deliberately
 * leaves each one an ordinary call node (expanding it would make the source unwritable
 * from the tree), so this is where the comprehension appears — in the checker's own
 * lowering, which is also why a macro is **not** a dispatched call in the call listing.
 *
 * Which arguments a macro binds a name over is declared once, in
 * `comprehension-bindings.ts`, and read both here and by the free-variable query. Two
 * tables would be two answers to "what does this macro bind".
 */

import type { CelType, RecordType } from "./cel-type.js";
import {
  BOOL,
  DYN,
  INT,
  STRING,
  formatType,
  isDyn,
  listOf,
  mapOf,
  optionalOf,
  parameterOf,
  recordValueType,
  unify,
  unionOf,
} from "./cel-type.js";
import type { CelCheckCode } from "./check-diagnostic.js";
import { boundNames, namespaceMacroBinding, receiverMacroBinding, type ComprehensionBinding } from "./comprehension-bindings.js";
import { provenWhereTrue, type Proof } from "./nullable-access.js";
import type { SchemaDependency } from "./schema-dependencies.js";
import { ELEMENT_EDGE } from "./schema-dependencies.js";
import type { CelNode, SourceRange } from "./syntax-tree.js";

/** What a macro needs of the checker around it. */
export interface MacroHost {
  /** The type of a subexpression, in the scope that holds here. */
  typeOf(node: CelNode): CelType;
  /** The type of a subexpression the macro descends into or hands on unread. */
  typeOfOperand(node: CelNode): CelType;
  /**
   * The type of a subexpression with extra names in scope; `passedOn` when the macro hands
   * it on as its own answer rather than using it, `nodes` the schema node each name's
   * value was read from, and `proofs` what a guard proves there of the names bound. No
   * proof made outside about a name bound here holds inside.
   */
  typeOfBinding(
    node: CelNode,
    bindings: ReadonlyMap<string, CelType>,
    passedOn?: boolean,
    nodes?: ReadonlyMap<string, SchemaDependency | undefined>,
    proofs?: readonly Proof[],
  ): CelType;
  /**
   * The type of a select read as a question about PRESENCE — `has()`'s argument. It is
   * the same reading `.?b` gets, which is what keeps the two forms of one question from
   * answering differently about a union whose branches do not all hold the member.
   */
  typeOfPresence(node: Extract<CelNode, { kind: "select" }>): CelType;
  report(code: CelCheckCode, message: string, range: SourceRange, detail?: { readonly schemaNode?: SchemaDependency }): void;
  /** A descent into one member of a container: a list's element. */
  readMember(container: CelType, key: string): void;
  /** What a record holds under a key no literal names: the union of every member type, each read. */
  recordMemberValue(record: RecordType): CelType;
  /** The schema node a subexpression's type was read from (`schema-nodes.ts`). */
  nodeAt(node: CelNode): SchemaDependency | undefined;
  /** The schema node a container's member was read from. */
  memberNode(container: CelType, key: string): SchemaDependency | undefined;
  /** The schema node a union's member `at` was read from. */
  unionMemberNode(union: CelType, at: number): SchemaDependency | undefined;
  /** Says a macro's answer was read from a schema node. */
  locate(node: CelNode, at: SchemaDependency | undefined): void;
  /** Says `node`'s value is one of `answers`', each checked as its type (`ResultOrigin`). */
  relay(node: CelNode, answers: readonly (readonly [CelNode, CelType])[]): void;
}

/** The reserved namespaces a macro is written on, and the macros on each. */
const NAMESPACE_MACROS: Readonly<Record<string, readonly string[]>> = {
  cel: ["bind"],
  optional: ["of", "none", "ofNonZeroValue"],
};

/** The optional library's two name-binding members, which no signature can state. */
const OPTIONAL_BINDING_MACROS = new Set(["optMap", "optFlatMap"]);

/** Whether a call is a macro at all — asked before any overload is looked for. */
export function isMacroCall(node: CelNode): boolean {
  if (node.kind === "call") return node.name === "has" && node.args.length === 1;
  if (node.kind !== "receiverCall") return false;
  if (receiverMacroBinding(node.name, node.args.length)) return true;
  const receiver = node.receiver;
  if (receiver.kind !== "ident") return false;
  const on = NAMESPACE_MACROS[receiver.name];
  return on !== undefined && on.includes(node.name);
}

/**
 * The type of a macro call. `isMacroCall` has already said it is one; anything this
 * cannot type reports its own diagnostic and answers `dyn`, so one mistake stays one.
 */
export function checkMacro(node: CelNode, host: MacroHost): CelType {
  if (node.kind === "call") return checkHas(node, host);
  if (node.kind !== "receiverCall") return DYN;
  const receiver = node.receiver;
  if (receiver.kind === "ident" && NAMESPACE_MACROS[receiver.name]) {
    return receiver.name === "cel"
      ? checkBind(node, host)
      : checkOptionalNamespace(node, host);
  }
  if (OPTIONAL_BINDING_MACROS.has(node.name) && node.args.length === 2) {
    return checkOptionalBinding(node, host);
  }
  return checkComprehension(node, host);
}

/**
 * `opt.optMap(v, expr)` and `opt.optFlatMap(v, expr)`: the held value under a name, for
 * one expression. `optMap` wraps what that expression answers; `optFlatMap` takes an
 * optional from it and does not wrap it again.
 */
function checkOptionalBinding(node: Extract<CelNode, { kind: "receiverCall" }>, host: MacroHost): CelType {
  const receiver = host.typeOfOperand(node.receiver);
  const name = node.args[0]!;
  if (name.kind !== "ident") return DYN;
  let held: CelType = DYN;
  if (receiver.kind === "optional") held = receiver.value;
  else if (!isDyn(receiver) && receiver.kind !== "parameter") {
    host.report(
      "CEL_TYPE_ERROR",
      `${node.name} reads an optional, and ${formatType(receiver)} is not one`,
      node.receiver.range,
      { schemaNode: host.nodeAt(node.receiver) },
    );
  }
  const result = host.typeOfBinding(
    node.args[1]!,
    new Map([[name.name, held]]),
    node.name === "optMap",
    new Map([[name.name, receiver.kind === "optional" ? host.nodeAt(node.receiver) : undefined]]),
  );
  // The wrapping is one value, the optional; its node still names what a verdict reads.
  if (node.name === "optMap") {
    host.locate(node, host.nodeAt(node.args[1]!));
    return optionalOf(result);
  }
  if (result.kind === "optional" || isDyn(result) || result.kind === "parameter") {
    host.locate(node, host.nodeAt(node.args[1]!));
    host.relay(node, [[node.args[1]!, result]]);
    return result;
  }
  host.report(
    "CEL_TYPE_ERROR",
    `optFlatMap's expression must answer an optional, and it answers ${formatType(result)}`,
    node.args[1]!.range,
    { schemaNode: host.nodeAt(node.args[1]!) },
  );
  return optionalOf(DYN);
}

/** `has(a.b)` — a question about presence. Its shape is already validated. */
function checkHas(node: Extract<CelNode, { kind: "call" }>, host: MacroHost): CelType {
  const argument = node.args[0]!;
  if (argument.kind === "select") host.typeOfPresence(argument);
  return BOOL;
}

/** `cel.bind(name, value, body)` — a name for one value, in scope in the body alone. */
function checkBind(node: Extract<CelNode, { kind: "receiverCall" }>, host: MacroHost): CelType {
  const binding = namespaceMacroBinding("cel", node.name, node.args.length);
  if (!binding) {
    host.report(
      "CEL_INVALID_ARGUMENT",
      "cel.bind(name, value, body) takes three arguments: a name, its value, and the expression that reads it",
      node.range,
    );
    return DYN;
  }
  const name = node.args[binding.variables[0]!]!;
  if (name.kind !== "ident") return DYN;
  const value = host.typeOfOperand(node.args[1]!);
  const body = host.typeOfBinding(
    node.args[2]!,
    new Map([[name.name, value]]),
    true,
    new Map([[name.name, host.nodeAt(node.args[1]!)]]),
  );
  host.locate(node, host.nodeAt(node.args[2]!));
  host.relay(node, [[node.args[2]!, body]]);
  return body;
}

/** `optional.of(v)`, `optional.ofNonZeroValue(v)` and `optional.none()`. */
function checkOptionalNamespace(node: Extract<CelNode, { kind: "receiverCall" }>, host: MacroHost): CelType {
  if (node.name === "none") {
    if (node.args.length !== 0) {
      host.report("CEL_INVALID_ARGUMENT", "optional.none() takes no argument", node.range);
    }
    return optionalOf(parameterOf("T"));
  }
  if (node.args.length !== 1) {
    host.report("CEL_INVALID_ARGUMENT", `optional.${node.name}(value) takes one argument`, node.range);
    return optionalOf(DYN);
  }
  const held = host.typeOfOperand(node.args[0]!);
  host.locate(node, host.nodeAt(node.args[0]!));
  return optionalOf(held);
}

/** `all`, `exists`, `exists_one`, `filter` and `map` over a list or a map, and the two-variable forms. */
function checkComprehension(node: Extract<CelNode, { kind: "receiverCall" }>, host: MacroHost): CelType {
  const binding = receiverMacroBinding(node.name, node.args.length)!;
  const receiver = host.typeOfOperand(node.receiver);
  if (binding.variables.length === 2) return checkPairComprehension(node, binding, receiver, host);
  const element = iterationType(receiver, node, host);
  const names = boundNames(node.args, binding);
  if (!names) return DYN;
  const bindings = new Map([[names[0]!, element]]);
  const nodes = new Map([[names[0]!, receiver.kind === "list" ? host.memberNode(receiver, ELEMENT_EDGE) : undefined]]);
  const scoped = scopedTypes(node, binding, bindings, nodes, node.name === "map", host);

  if (node.name === "all" || node.name === "exists" || node.name === "exists_one") {
    requireBool(scoped[0]!, node.name, host);
    return BOOL;
  }
  if (node.name === "filter") {
    requireBool(scoped[0]!, node.name, host);
    return listOf(element);
  }
  // `map` in both arities: the last scoped argument is the transform, and a third
  // argument makes the one before it a filter.
  if (scoped.length === 2) requireBool(scoped[0]!, node.name, host);
  return listOf(scoped.at(-1)!.type);
}

/**
 * The type of each scoped argument with the macro's names bound. Where the macro has a
 * transform it is the last scoped argument, handed on as the answer, and one before it is a
 * filter: `map(e, p, t)` lowers to `p ? [t] : []`, so the transform is read under what `p` proves.
 */
function scopedTypes(
  node: Extract<CelNode, { kind: "receiverCall" }>,
  binding: ComprehensionBinding,
  bindings: ReadonlyMap<string, CelType>,
  nodes: ReadonlyMap<string, SchemaDependency | undefined>,
  transforms: boolean,
  host: MacroHost,
): { node: CelNode; type: CelType }[] {
  const transform = transforms ? binding.scopedArguments.at(-1) : undefined;
  const filter = transform !== undefined && binding.scopedArguments.length === 2 ? binding.scopedArguments[0] : undefined;
  return binding.scopedArguments.map((at) => ({
    node: node.args[at]!,
    type: host.typeOfBinding(
      node.args[at]!,
      bindings,
      at === transform,
      nodes,
      at === transform && filter !== undefined ? provenWhereTrue(node.args[filter]!) : [],
    ),
  }));
}

/**
 * The two-variable comprehensions: an index and element of a list, or a key and value of a
 * map, bound per step. `all`, `exists`, `existsOne` and `exists_one` answer `bool`;
 * `transformList` a list of the transform's type; `transformMap` a map from the receiver's
 * keys (a list's indexes are `int`) to it; `transformMapEntry` the map the transform answers.
 */
function checkPairComprehension(
  node: Extract<CelNode, { kind: "receiverCall" }>,
  binding: ComprehensionBinding,
  receiver: CelType,
  host: MacroHost,
): CelType {
  const [first, second] = iterationPair(receiver, node, host);
  const names = boundNames(node.args, binding);
  if (!names) return DYN;
  const bindings = new Map([
    [names[0]!, first],
    [names[1]!, second],
  ]);
  const valueNode =
    receiver.kind === "list" || receiver.kind === "map" ? host.memberNode(receiver, ELEMENT_EDGE) : undefined;
  const nodes = new Map<string, SchemaDependency | undefined>([
    [names[0]!, undefined],
    [names[1]!, valueNode],
  ]);
  const transforms = node.name.startsWith("transform");
  const scoped = scopedTypes(node, binding, bindings, nodes, transforms, host);
  if (!transforms) {
    requireBool(scoped[0]!, node.name, host);
    return BOOL;
  }
  if (scoped.length === 2) requireBool(scoped[0]!, node.name, host);
  const transform = scoped.at(-1)!;
  if (node.name === "transformList") return listOf(transform.type);
  if (node.name === "transformMap") return mapOf(first, transform.type);
  return entryMapType(transform, host);
}

/** What `transformMapEntry` builds: the map its transform answers, a record read as the string-keyed map it is. */
function entryMapType(transform: { node: CelNode; type: CelType }, host: MacroHost): CelType {
  const { type } = transform;
  if (isDyn(type) || type.kind === "parameter") return mapOf(DYN, DYN);
  const members = type.kind === "union" ? type.members : [type];
  const maps: CelType[] = [];
  for (const member of members) {
    if (member.kind === "map") maps.push(member);
    else if (member.kind === "record") maps.push(mapOf(STRING, recordValueType(member)));
    else if (isDyn(member) || member.kind === "parameter") maps.push(mapOf(DYN, DYN));
    else {
      host.report(
        "CEL_TYPE_ERROR",
        `transformMapEntry's transform must answer a map, and it answers ${formatType(type)}`,
        transform.node.range,
        { schemaNode: host.nodeAt(transform.node) },
      );
      return mapOf(DYN, DYN);
    }
  }
  const joined = maps.reduce((left, right) => unify(left, right));
  return joined.kind === "map" ? joined : mapOf(DYN, DYN);
}

function requireBool(
  scoped: { node: CelNode; type: CelType },
  name: string,
  host: MacroHost,
): void {
  if (isDyn(scoped.type) || scoped.type.kind === "parameter") return;
  if (scoped.type.kind === "primitive" && scoped.type.name === "bool") return;
  host.report(
    "CEL_TYPE_ERROR",
    `${name}'s test must be bool, and it is ${formatType(scoped.type)}`,
    scoped.node.range,
    { schemaNode: host.nodeAt(scoped.node) },
  );
}

/**
 * What one element of a comprehension's receiver is: a list's element, a map's key — over a
 * union of lists and maps, the union of each member's. A member that is neither is refused,
 * naming it.
 */
function iterationType(receiver: CelType, node: CelNode, host: MacroHost): CelType {
  if (isDyn(receiver) || receiver.kind === "parameter") return DYN;
  if (receiver.kind === "union") {
    const elements: CelType[] = [];
    for (const [at, member] of receiver.members.entries()) {
      if (member.kind === "parameter") return DYN;
      if (!iterable(member)) {
        host.report(
          "CEL_TYPE_ERROR",
          `a comprehension reads a list or a map, and ${formatType(member)}, a member of ${formatType(receiver)}, is neither`,
          node.kind === "receiverCall" ? node.receiver.range : node.range,
          {
            schemaNode:
              host.unionMemberNode(receiver, at) ?? (node.kind === "receiverCall" ? host.nodeAt(node.receiver) : undefined),
          },
        );
        return DYN;
      }
      elements.push(iterationType(member, node, host));
    }
    return unionOf(elements);
  }
  if (receiver.kind === "list") {
    host.readMember(receiver, ELEMENT_EDGE);
    return receiver.element;
  }
  if (receiver.kind === "map") return receiver.key;
  if (receiver.kind === "record") return { kind: "primitive", name: "string" };
  host.report(
    "CEL_TYPE_ERROR",
    `a comprehension reads a list or a map, and ${formatType(receiver)} is neither`,
    node.kind === "receiverCall" ? node.receiver.range : node.range,
    { schemaNode: node.kind === "receiverCall" ? host.nodeAt(node.receiver) : undefined },
  );
  return DYN;
}

/**
 * What one step of a two-variable comprehension binds: a list's index (`int`) and element, a
 * map's key and value, a record's member name and the union of its member types — over a
 * union of lists and maps, the union of each member's. A member that is neither is refused,
 * naming it.
 */
function iterationPair(receiver: CelType, node: Extract<CelNode, { kind: "receiverCall" }>, host: MacroHost): [CelType, CelType] {
  if (isDyn(receiver) || receiver.kind === "parameter") return [DYN, DYN];
  if (receiver.kind === "union") {
    const firsts: CelType[] = [];
    const seconds: CelType[] = [];
    for (const [at, member] of receiver.members.entries()) {
      if (member.kind === "parameter") return [DYN, DYN];
      if (!iterable(member)) {
        host.report(
          "CEL_TYPE_ERROR",
          `a comprehension reads a list or a map, and ${formatType(member)}, a member of ${formatType(receiver)}, is neither`,
          node.receiver.range,
          { schemaNode: host.unionMemberNode(receiver, at) ?? host.nodeAt(node.receiver) },
        );
        return [DYN, DYN];
      }
      const [first, second] = iterationPair(member, node, host);
      firsts.push(first);
      seconds.push(second);
    }
    return [unionOf(firsts), unionOf(seconds)];
  }
  if (receiver.kind === "list") {
    host.readMember(receiver, ELEMENT_EDGE);
    return [INT, receiver.element];
  }
  if (receiver.kind === "map") {
    host.readMember(receiver, ELEMENT_EDGE);
    return [receiver.key, receiver.value];
  }
  if (receiver.kind === "record") return [STRING, host.recordMemberValue(receiver)];
  host.report(
    "CEL_TYPE_ERROR",
    `a comprehension reads a list or a map, and ${formatType(receiver)} is neither`,
    node.receiver.range,
    { schemaNode: host.nodeAt(node.receiver) },
  );
  return [DYN, DYN];
}

function iterable(type: CelType): boolean {
  return type.kind === "list" || type.kind === "map" || type.kind === "record";
}
