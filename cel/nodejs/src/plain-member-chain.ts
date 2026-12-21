/**
 * Reading and rewriting expressions a host passes on as source.
 *
 * A host that evaluates an expression somewhere else sends it as canonical source, after
 * putting what it knows at load into it: `plainMemberChain` says whether an expression only
 * NAMES a place (`row.id`), `rootMemberReads` lists what an expression reads of a root, and
 * `substituteRootMembers` writes exactly what each read reaches into the expression as
 * literals, so the receiver needs no binding for them.
 */

import { boundNames, namespaceMacroBinding, receiverMacroBinding } from "./comprehension-bindings.js";
import { isCelDuration, isCelMap, isCelRecord, isCelTimestamp, isCelUint, type CelMap } from "./cel-value.js";
import { formatDuration } from "./duration-value.js";
import { RESERVED_NAMESPACES } from "./namespace-resolution.js";
import type { CelCallNode, CelNode, CelLiteral, SourceRange } from "./syntax-tree.js";
import { formatTimestamp } from "./timestamp-value.js";

/** An expression that is a member chain: its root name and the member names read from it. */
export interface PlainMemberChain {
  readonly root: string;
  readonly path: readonly string[];
}

/**
 * The chain an expression is when it is nothing but a root name followed by plain member
 * reads — `a`, `a.b.c`, `` a.`b-c` ``, `a['b']` — and nothing otherwise: an absolute name,
 * an optional read, a call, an operator or a non-literal or non-string index is no chain.
 */
export function plainMemberChain(node: CelNode): PlainMemberChain | undefined {
  const path: string[] = [];
  let current = node;
  for (;;) {
    if (current.kind === "select") {
      if (current.optional) return undefined;
      path.unshift(current.field);
      current = current.operand;
    } else if (current.kind === "index") {
      const index = current.index;
      if (current.optional || index.kind !== "literal" || index.literal.type !== "string") return undefined;
      path.unshift(index.literal.value);
      current = current.operand;
    } else if (current.kind === "ident") {
      return current.absolute ? undefined : { root: current.name, path };
    } else {
      return undefined;
    }
  }
}

/** A value with no CEL literal spelling, and why. */
export interface NoLiteralSpelling {
  /** The path of the offending value within the substituted root, `a.b[2]`. */
  readonly at: string;
  readonly reason: string;
}

/**
 * Whether the value has a CEL literal spelling, `undefined` when it does and the refusal when
 * not. A value has one when it is null, a boolean, a string, a finite double, an int64, a
 * uint, bytes, an instant, a duration, or a list or map of such (a map's keys a string, an
 * int, a uint or a bool). An optional, a type, an error, NaN and the infinities, and any
 * host value have none.
 */
export function literalSpellingRefusal(value: unknown): NoLiteralSpelling | undefined {
  try {
    spell(value, "", RANGE);
    return undefined;
  } catch (refusal) {
    if (refusal instanceof SpellingRefusal) return refusal.refusal;
    throw refusal;
  }
}

class SpellingRefusal extends Error {
  constructor(
    readonly refusal: NoLiteralSpelling,
    readonly whole = false,
  ) {
    super(refusal.reason);
  }
}

const RANGE: SourceRange = [0, 0];

function refuse(at: string, reason: string, whole = false): never {
  throw new SpellingRefusal({ at, reason }, whole);
}

function literal(literal: CelLiteral, range: SourceRange): CelNode {
  return { kind: "literal", literal, range };
}

function call(name: string, text: string, range: SourceRange): CelCallNode {
  return { kind: "call", name, nameRange: range, args: [literal({ type: "string", value: text }, range)], range };
}

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

function spell(value: unknown, at: string, range: SourceRange): CelNode {
  if (value === null) return literal({ type: "null" }, range);
  if (typeof value === "boolean") return literal({ type: "bool", value }, range);
  if (typeof value === "string") return literal({ type: "string", value }, range);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) refuse(at, "a double that is not finite has no CEL literal");
    return literal({ type: "double", value }, range);
  }
  if (typeof value === "bigint") {
    if (value < INT64_MIN || value > INT64_MAX) refuse(at, "an integer outside int64 has no CEL literal");
    return literal({ type: "int", value }, range);
  }
  if (typeof value !== "object") refuse(at, `a ${typeof value} has no CEL literal`);
  if (isCelUint(value)) return literal({ type: "uint", value: value.value }, range);
  if (value instanceof Uint8Array) return literal({ type: "bytes", value }, range);
  if (isCelTimestamp(value)) return call("timestamp", formatTimestamp(value), range);
  if (isCelDuration(value)) return call("duration", formatDuration(value), range);
  if (Array.isArray(value)) {
    return { kind: "list", range, elements: value.map((item, index) => ({ value: spell(item, `${at}[${index}]`, range), optional: false })) };
  }
  if (isCelMap(value)) {
    return {
      kind: "map",
      range,
      entries: [...value.entries.values()].map(({ key, value: item }) => {
        const label = `${at}[${String(key)}]`;
        const keyNode =
          typeof key === "string"
            ? literal({ type: "string", value: key }, range)
            : typeof key === "boolean"
              ? literal({ type: "bool", value: key }, range)
              : literal({ type: "int", value: key as bigint }, range);
        return { key: keyNode, value: spell(item, label, range), optional: false };
      }),
    };
  }
  if (isCelRecord(value)) {
    return {
      kind: "map",
      range,
      entries: Object.entries(value).map(([key, item]) => ({
        key: literal({ type: "string", value: key }, range),
        value: spell(item, at === "" ? key : `${at}.${key}`, range),
        optional: false,
      })),
    };
  }
  return refuse(at, "a value of this kind has no CEL literal");
}


/** A literal step of a read of the root: a member name, or a string, int, uint or bool key. */
export interface RootMemberStep {
  readonly key: string | bigint | boolean;
  /** `.?f` or `[?lit]`. */
  readonly optional: boolean;
}

/**
 * One read of the root `name` in an expression: the literal steps it takes from the root
 * (`.f`, `.?f`, `[lit]`, `[?lit]` — an int or uint literal steps into a list), ending at the
 * first other step; a read taking none is `whole`. A presence test (`has(root.a.b)`) whose
 * every step is literal is one read with `presence` set: its last step asks whether the
 * holder reached by the others holds it, and the value there is never read.
 */
export interface RootMemberRead {
  readonly node: CelNode;
  readonly steps: readonly RootMemberStep[];
  readonly whole: boolean;
  readonly presence: boolean;
}

interface ChainRead extends RootMemberRead {
  readonly root: CelNode;
  /** The select and index nodes from the root outwards, literal ones first. */
  readonly links: readonly CelNode[];
}

type ReadHandler = (read: ChainRead, map: (node: CelNode) => CelNode) => CelNode;

function stepOf(link: CelNode): RootMemberStep | undefined {
  if (link.kind === "select") return { key: link.field, optional: link.optional };
  if (link.kind !== "index" || link.index.kind !== "literal") return undefined;
  const literal = link.index.literal;
  if (literal.type === "string" || literal.type === "bool") return { key: literal.value, optional: link.optional };
  if (literal.type === "int" || literal.type === "uint") return { key: literal.value, optional: link.optional };
  return undefined;
}

/**
 * The tree with every read of the root `name` handed to `handler`, which answers the node
 * that replaces it. A name an expression binds itself (a comprehension variable,
 * `cel.bind`) is another value and is not a read; an absolute `.name` always is.
 */
function rewriteRootReads(tree: CelNode, name: string, handler: ReadHandler): CelNode {
  const bound = new Map<string, number>();
  return map(tree);

  function reads(node: CelNode): boolean {
    return node.kind === "ident" && node.name === name && (node.absolute || !bound.has(name));
  }

  function chainAt(node: CelNode): ChainRead | undefined {
    const links: CelNode[] = [];
    let current = node;
    while (current.kind === "select" || current.kind === "index") {
      links.push(current);
      current = current.operand;
    }
    if (!reads(current)) return undefined;
    links.reverse();
    const steps: RootMemberStep[] = [];
    for (const link of links) {
      const step = stepOf(link);
      if (!step) break;
      steps.push(step);
    }
    return { node, root: current, links, steps, whole: steps.length === 0, presence: false };
  }

  function presenceAt(node: CelNode): ChainRead | undefined {
    if (node.kind !== "call" || node.name !== "has" || node.args.length !== 1) return undefined;
    const argument = node.args[0]!;
    if (argument.kind !== "select" || argument.optional) return undefined;
    const chain = chainAt(argument);
    if (!chain || chain.steps.length !== chain.links.length) return undefined;
    return { ...chain, node, presence: true };
  }

  function map(node: CelNode): CelNode {
    switch (node.kind) {
      case "ident":
        if (!reads(node)) return node;
        return handler({ node, root: node, links: [], steps: [], whole: true, presence: false }, map);
      case "literal":
      case "unparsed":
        return node;
      case "select":
      case "index": {
        const chain = chainAt(node);
        if (chain) return handler(chain, map);
        return node.kind === "select"
          ? { ...node, operand: map(node.operand) }
          : { ...node, operand: map(node.operand), index: map(node.index) };
      }
      case "list":
        return { ...node, elements: node.elements.map((element) => ({ ...element, value: map(element.value) })) };
      case "map":
        return { ...node, entries: node.entries.map((entry) => ({ ...entry, key: map(entry.key), value: map(entry.value) })) };
      case "struct":
        return { ...node, entries: node.entries.map((entry) => ({ ...entry, value: map(entry.value) })) };
      case "call": {
        const presence = presenceAt(node);
        if (presence) return handler(presence, map);
        return { ...node, args: node.args.map(map) };
      }
      case "qcall":
        return { ...node, args: node.args.map(map) };
      case "receiverCall":
        return mapReceiverCall(node);
      case "unary":
        return { ...node, operand: map(node.operand) };
      case "binary":
        return { ...node, left: map(node.left), right: map(node.right) };
      case "conditional":
        return { ...node, condition: map(node.condition), whenTrue: map(node.whenTrue), whenFalse: map(node.whenFalse) };
    }
  }

  function mapReceiverCall(node: Extract<CelNode, { kind: "receiverCall" }>): CelNode {
    const onNamespace = node.receiver.kind === "ident" && RESERVED_NAMESPACES.includes(node.receiver.name);
    const binding = onNamespace
      ? namespaceMacroBinding((node.receiver as { name: string }).name, node.name, node.args.length)
      : receiverMacroBinding(node.name, node.args.length);
    const receiver = onNamespace ? node.receiver : map(node.receiver);
    const names = binding ? boundNames(node.args, binding) : undefined;
    if (!binding || !names) return { ...node, receiver, args: node.args.map(map) };
    const args = node.args.map((argument, at) => {
      if (binding.variables.includes(at)) return argument;
      if (!binding.scopedArguments.includes(at)) return map(argument);
      for (const name of names) bound.set(name, (bound.get(name) ?? 0) + 1);
      try {
        return map(argument);
      } finally {
        for (const name of names) {
          const held = bound.get(name)!;
          if (held === 1) bound.delete(name);
          else bound.set(name, held - 1);
        }
      }
    });
    return { ...node, receiver, args };
  }
}

/**
 * Every read of the root `name` in the tree, in source order: the literal path each takes
 * and whether it reads the root as a whole. The one reader the substitution, the kernel's
 * judgement of a delegated field and `telo check` share.
 */
export function rootMemberReads(tree: CelNode, name: string): RootMemberRead[] {
  const reads: RootMemberRead[] = [];
  rewriteRootReads(tree, name, (read, map) => {
    reads.push({ node: read.node, steps: read.steps, whole: read.whole, presence: read.presence });
    for (const link of read.links.slice(read.steps.length)) if (link.kind === "index") map(link.index);
    return read.node;
  });
  return reads;
}

/** What `substituteRootMembers` answers: the rewritten tree, or the read that cannot be written. */
export type RootSubstitution =
  | { readonly ok: true; readonly tree: CelNode }
  | { readonly ok: false; readonly at: string; readonly reason: string; readonly whole?: true };

function stepText(step: RootMemberStep): string {
  return typeof step.key === "string" ? `.${step.key}` : `[${String(step.key)}]`;
}

type Container = CelMap | readonly unknown[] | Record<string, unknown>;

function isContainer(value: unknown): value is Container {
  return Array.isArray(value) || isCelMap(value) || isCelRecord(value);
}

/** What a container holds at a key: the entry, nothing, or `unusable` for a key the container's
 *  type cannot be read by (a list by a string), which no form of a read forgives. */
function lookup(container: Container, key: RootMemberStep["key"]): { value: unknown } | "unusable" | undefined {
  if (Array.isArray(container)) {
    if (typeof key !== "bigint") return "unusable";
    if (key < 0n || key >= BigInt(container.length)) return undefined;
    return { value: container[Number(key)] };
  }
  if (isCelMap(container)) {
    const entry = container.entries.get(key);
    return entry ? { value: entry.value } : undefined;
  }
  if (typeof key !== "string" || !Object.prototype.hasOwnProperty.call(container, key)) return undefined;
  return { value: (container as Record<string, unknown>)[key] };
}

type Resolution =
  | { readonly kind: "empty"; readonly container: unknown; readonly consumed: number }
  | { readonly kind: "none"; readonly consumed: number }
  | { readonly kind: "value"; readonly value: unknown; readonly label: string; readonly optional: boolean; readonly consumed: number };

/**
 * The tree with every read of the root `name` written as the literal of exactly what its
 * longest literal path reaches in `members` — `variables.limit` is `3`, `variables.o.a` the
 * `a` of `o` alone, whatever else `o` holds staying behind. The steps after that path are
 * kept, so a computed key or a method call still runs where the value is. A step a map or
 * list does not hold leaves that container written empty and the step kept, so evaluation
 * answers the error the original would have; from an optional step on, the path keeps
 * resolving to `optional.of(…)` or `optional.none()`. `has(<literal path>)` is `true` or
 * `false` and ships nothing. A read of the root as a whole — bare, or with a computed first
 * step — is refused, as is a first member `declared` does not hold, a value with no CEL
 * literal spelling that the path reaches or goes beneath, and the tree stays unchanged. A
 * name an expression binds itself is another value and is left alone; an absolute `.name`
 * always means the root.
 */
export function substituteRootMembers(
  tree: CelNode,
  name: string,
  members: Readonly<Record<string, unknown>>,
  declared: Iterable<string> = Object.keys(members),
): RootSubstitution {
  const declaredNames = new Set(declared);
  try {
    return { ok: true, tree: rewriteRootReads(tree, name, substitute) };
  } catch (refusal) {
    if (refusal instanceof SpellingRefusal) return { ok: false, ...refusal.refusal, ...(refusal.whole ? { whole: true as const } : {}) };
    throw refusal;
  }

  function resolve(steps: readonly RootMemberStep[], count: number): Resolution {
    let current: unknown = members;
    let label = name;
    let optional = false;
    let none = false;
    for (let at = 0; at < count; at++) {
      if (none) continue;
      const step = steps[at]!;
      let found: { value: unknown } | undefined;
      if (at === 0) {
        if (typeof step.key !== "string" || !declaredNames.has(step.key)) {
          refuse(`${name}${stepText(step)}`, `${name} holds no member '${String(step.key)}'`);
        }
        found = Object.prototype.hasOwnProperty.call(members, step.key) ? { value: members[step.key] } : undefined;
      } else {
        if (!isContainer(current)) return { kind: "value", value: current, label, optional, consumed: at };
        const read = lookup(current, step.key);
        if (read === "unusable") return { kind: "value", value: current, label, optional, consumed: at };
        found = read;
      }
      label += stepText(step);
      if (found) {
        current = found.value;
        if (step.optional) optional = true;
      } else if (optional || step.optional) {
        none = true;
        optional = true;
      } else {
        return { kind: "empty", container: at === 0 ? members : current, consumed: at };
      }
    }
    return none ? { kind: "none", consumed: count } : { kind: "value", value: current, label, optional, consumed: count };
  }

  function headOf(resolution: Resolution, range: SourceRange): CelNode {
    if (resolution.kind === "empty") {
      return Array.isArray(resolution.container)
        ? { kind: "list", range, elements: [] }
        : { kind: "map", range, entries: [] };
    }
    if (resolution.kind === "none") return optionalCall("none", [], range);
    const spelled = spell(resolution.value, resolution.label, range);
    return resolution.optional ? optionalCall("of", [spelled], range) : spelled;
  }

  function rebuild(head: CelNode, consumed: number, read: ChainRead, map: (node: CelNode) => CelNode): CelNode {
    let node = head;
    for (const link of read.links.slice(consumed)) {
      node = link.kind === "index" ? { ...link, operand: node, index: map(link.index) } : { ...(link as Extract<CelNode, { kind: "select" }>), operand: node };
    }
    return node;
  }

  function substitute(read: ChainRead, map: (node: CelNode) => CelNode): CelNode {
    if (read.whole) {
      refuse(name, `${name} is read as a whole: name the member it holds (${name}.<name>)`, true);
    }
    const range = read.root.range;
    if (read.presence) {
      const holders = read.steps.length - 1;
      const resolution = resolve(read.steps, holders);
      const last = read.steps[holders]!;
      if (resolution.kind === "value" && resolution.consumed === holders && !resolution.optional) {
        if (holders === 0) {
          if (typeof last.key !== "string" || !declaredNames.has(last.key)) {
            refuse(`${name}${stepText(last)}`, `${name} holds no member '${String(last.key)}'`);
          }
          return literal({ type: "bool", value: Object.prototype.hasOwnProperty.call(members, last.key) }, read.node.range);
        }
        if (isContainer(resolution.value) && !Array.isArray(resolution.value)) {
          return literal({ type: "bool", value: lookup(resolution.value, last.key) !== undefined }, read.node.range);
        }
      }
      const argument = rebuild(headOf(resolution, range), resolution.consumed, read, map);
      return { ...(read.node as CelCallNode), args: [argument] };
    }
    const resolution = resolve(read.steps, read.steps.length);
    return rebuild(headOf(resolution, range), resolution.consumed, read, map);
  }
}

function optionalCall(name: "of" | "none", args: CelNode[], range: SourceRange): CelNode {
  return {
    kind: "receiverCall",
    receiver: { kind: "ident", name: "optional", absolute: false, range },
    name,
    nameRange: range,
    args,
    range,
  };
}
