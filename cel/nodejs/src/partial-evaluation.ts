/**
 * An evaluation some of whose values are not known: the answer where the expression does not
 * depend on them, and otherwise which of them it depends on.
 *
 * A host binds {@link celUnknown} where a value is not known — at a name, or at any depth of
 * the maps and lists it hands over — and a {@link CelPartialProgram} evaluates around it,
 * cel-spec's partial evaluation. An unknown is not an absent value: `has()`, `.?` and an index
 * over one answer unknown. `&&`, `||`, `all` and `exists` answer what a known operand decides,
 * whichever side it is on; a conditional reads the branch its condition takes; everything else
 * is unknown where an operand is. An operand that FAILS keeps its own error, unless an unknown
 * beside it could still decide the operator around both.
 *
 * It refines the closure backend's lowering and is a lowering of its own, so an ordinary
 * program tests for none of this: bound in one, an unknown is the error of a value not held.
 */

import type { CelActivation } from "./activation.js";
import { boolOperand, type CelStep, type CompileTarget } from "./backend-runtime.js";
import type { CelExpression } from "./cel-expression.js";
import type { EvaluateOptions } from "./cel-program.js";
import {
  celError,
  isCelError,
  isCelMap,
  isCelOptional,
  isCelRecord,
  isThenable,
  asyncValueRefused,
  type CelError,
  type CelValue,
} from "./cel-value.js";
import { Compiler, type Binding } from "./closure-backend.js";
import { namespaceMacroBinding, receiverMacroBinding } from "./comprehension-bindings.js";
import { CelEvaluationError } from "./evaluation-error.js";
import { isMacroCall } from "./macro-check.js";
import { celLookup } from "./member-read.js";
import type { CelNode } from "./syntax-tree.js";

/** A value not known. */
export interface CelUnknown extends CelError {
  /** What is not known, each as the host named it. */
  readonly unknown: readonly unknown[];
  /** Known to be a value all the same: a comparison with `null` is decided. */
  readonly notNull: boolean;
}

/** A value that is not known, named by `sources`: what a partial evaluation depending on it
 *  answers. */
export function celUnknown(sources: readonly unknown[], options: { readonly notNull?: boolean } = {}): CelUnknown {
  return {
    ...celError("no_such_variable", "this value is not known"),
    unknown: sources,
    notNull: options.notNull === true,
  };
}

export function isCelUnknown(value: unknown): value is CelUnknown {
  return isCelError(value) && Array.isArray((value as Partial<CelUnknown>).unknown);
}

/** What a partial evaluation answers: the value, or every source it depends on, once each. */
export type CelPartialAnswer = { readonly value: CelValue } | { readonly unknown: readonly unknown[] };

export interface CelPartialProgram {
  readonly source: string;
  /** The answer, or a throw carrying the code of an error no unknown could have avoided. */
  evaluate(activation: CelActivation, options?: EvaluateOptions): CelPartialAnswer;
}

export function compilePartialExpression(expression: CelExpression, target: CompileTarget): CelPartialProgram {
  const compiler = new PartialCompiler(target);
  const step = compiler.compile(expression.root, undefined);
  const { slots } = compiler;
  return {
    source: expression.source,
    evaluate(activation, options = {}) {
      const value = step({
        activation,
        slots: new Array<CelValue>(slots),
        namespaceFunction: options.namespaceFunction,
        now: options.now,
        costBudget: options.costBudget,
      });
      const unknown = unknownWithin(value);
      if (unknown) return { unknown: unknown.unknown };
      const refused = isThenable(value) ? asyncValueRefused(value, [0, expression.source.length]) : value;
      if (isCelError(refused)) throw new CelEvaluationError(refused.code, refused.message, refused.range);
      return { value };
    },
  };
}

/** One unknown standing for every one of `unknowns`; nothing for none. */
function joined(unknowns: readonly CelUnknown[]): CelUnknown | undefined {
  if (unknowns.length < 2) return unknowns[0];
  return celUnknown([...new Set(unknowns.flatMap((each) => each.unknown))]);
}

/** What `value` is or holds, at any depth, that is not known. */
function unknownWithin(value: CelValue): CelUnknown | undefined {
  const found: CelUnknown[] = [];
  const seen = new Set<object>();
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const at = pending.pop();
    if (typeof at !== "object" || at === null || seen.has(at)) continue;
    seen.add(at);
    if (isCelUnknown(at)) found.push(at);
    else if (Array.isArray(at)) pending.push(...(at as readonly unknown[]));
    else if (isCelMap(at)) for (const entry of at.entries.values()) pending.push(entry.value);
    else if (isCelOptional(at)) pending.push(at.held);
    else if (isCelRecord(at)) pending.push(...Object.values(at));
  }
  return joined(found.reverse());
}

/** An operand as a strict operation takes it: its value, its own failure, or what of it is
 *  not known. */
const failureOf = (value: CelValue): CelError | undefined => (isCelError(value) && !isCelUnknown(value) ? value : undefined);

const isNullTest = (node: CelNode): boolean => node.kind === "binary" && (node.operator === "==" || node.operator === "!=");

/** What of an operation's operands it reads and is not known. */
type UnknownRead = (operands: readonly CelValue[]) => readonly (CelUnknown | undefined)[];

/** An operation reading each operand at every depth. */
const everything: UnknownRead = (operands) => operands.map(unknownWithin);

/** An operation reading no further than each operand itself. */
const operandsAlone: UnknownRead = (operands) => operands.map((operand) => (isCelUnknown(operand) ? operand : undefined));

/** `in`: a list is asked for a value among its items, a map for one of its keys. */
const membership: UnknownRead = (operands) => {
  const [member, container] = operands as [CelValue, CelValue];
  if (Array.isArray(container) || isCelUnknown(container) || unknownWithin(member)) return everything(operands);
  return operandsAlone([celLookup(container, member) as CelValue]);
};

/** `size` counts a container's entries, whatever they hold. */
const readByCall = (name: string): UnknownRead => (name === "size" ? operandsAlone : everything);

/** What a comprehension's body, for an element whose answer is not known, is taken to answer
 *  so the rest are read: what leaves the element without a say. */
const NEUTRAL_ANSWERS: Readonly<Record<string, CelValue>> = {
  all: true,
  exists: false,
  exists_one: false,
  existsOne: false,
  filter: false,
  map: null,
  transformList: null,
  transformMap: null,
  transformMapEntry: {},
};

/** What the elements read so far of each comprehension running now left unknown. */
type Unanswered = CelUnknown[][];

class PartialCompiler extends Compiler {
  /** Each comprehension body being compiled: what an element it leaves unknown answers. */
  private readonly bodies = new Map<CelNode, { readonly unanswered: Unanswered; readonly neutral: CelValue }>();

  override compile(node: CelNode, scope: Binding | undefined): CelStep {
    const body = this.bodies.get(node);
    if (!body) return this.compileNode(node, scope);
    this.bodies.delete(node);
    const step = this.compileNode(node, scope);
    const { unanswered, neutral } = body;
    return (frame) => {
      const answered = step(frame);
      if (!isCelUnknown(answered)) return answered;
      unanswered.at(-1)!.push(answered);
      return neutral;
    };
  }

  private compileNode(node: CelNode, scope: Binding | undefined): CelStep {
    switch (node.kind) {
      case "list":
        return this.strictStep(node, scope, node.elements.map((each) => each.value), operandsAlone, (at) => ({
          ...node,
          elements: node.elements.map((each, i) => ({ ...each, value: at[i]! })),
        }));
      case "map":
        return this.strictStep(node, scope, node.entries.flatMap((each) => [each.key, each.value]), operandsAlone, (at) => ({
          ...node,
          entries: node.entries.map((each, i) => ({ ...each, key: at[2 * i]!, value: at[2 * i + 1]! })),
        }));
      case "struct":
        return this.strictStep(node, scope, node.entries.map((each) => each.value), everything, (at) => ({
          ...node,
          entries: node.entries.map((each, i) => ({ ...each, value: at[i]! })),
        }));
      case "index":
        return this.strictStep(node, scope, [node.operand, node.index], operandsAlone, (at) => ({ ...node, operand: at[0]!, index: at[1]! }));
      case "unary":
        return this.strictStep(node, scope, [node.operand], everything, (at) => ({ ...node, operand: at[0]! }));
      case "binary":
        if (node.operator === "&&" || node.operator === "||") break;
        return this.strictStep(node, scope, [node.left, node.right], node.operator === "in" ? membership : everything, (at) => ({ ...node, left: at[0]!, right: at[1]! }));
      case "qcall":
        return this.strictStep(node, scope, node.args, everything, (at) => ({ ...node, args: at }));
      case "call":
        if (isMacroCall(node)) break;
        return this.strictStep(node, scope, node.args, readByCall(node.name), (at) => ({ ...node, args: at }));
      case "receiverCall":
        if (isMacroCall(node)) break;
        return this.strictStep(node, scope, [node.receiver, ...node.args], readByCall(node.name), (at) => ({
          ...node,
          receiver: at[0]!,
          args: at.slice(1),
        }));
    }
    return super.compile(node, scope);
  }

  /**
   * An operation every operand of which is read before it answers: the first operand failing of
   * its own, else what it reads that is not known, together, else the operation over their
   * values — `node` as the backend lowers it, each operand read from the slot its value is in.
   */
  private strictStep(
    node: CelNode,
    scope: Binding | undefined,
    operands: readonly CelNode[],
    unknownRead: UnknownRead,
    over: (operands: CelNode[]) => CelNode,
  ): CelStep {
    const steps = operands.map((operand) => this.compile(operand, scope));
    let inner = scope;
    const slots = operands.map(() => this.slots++);
    const held = operands.map((operand, i): CelNode => {
      // No source spells this name, so no name of the expression is captured.
      const name = `#${slots[i]}`;
      inner = { name, slot: slots[i]!, outer: inner };
      return { kind: "ident", name, absolute: false, range: operand.range };
    });
    const operation = super.compile(over(held), inner);
    const nullTest = isNullTest(node);
    return (frame) => {
      const values = steps.map((step) => step(frame));
      for (const value of values) {
        const failure = failureOf(value);
        if (failure) return failure;
      }
      const unknowns = unknownRead(values).filter((unknown) => unknown !== undefined);
      if (unknowns.length > 0) {
        const other = nullTest && values.includes(null) ? values[values[0] === null ? 1 : 0]! : undefined;
        const decided = other !== undefined && (!isCelUnknown(other) || other.notNull);
        return decided ? (node as Extract<CelNode, { kind: "binary" }>).operator === "!=" : joined(unknowns)!;
      }
      values.forEach((value, i) => (frame.slots[slots[i]!] = value));
      return operation(frame);
    };
  }

  protected override binaryStep(node: Extract<CelNode, { kind: "binary" }>, scope: Binding | undefined): CelStep {
    const { operator, range } = node;
    if (operator !== "&&" && operator !== "||") return super.binaryStep(node, scope);
    const left = this.compile(node.left, scope);
    const right = this.compile(node.right, scope);
    const decided = operator === "||";
    return (frame) => {
      const a = boolOperand(left(frame), range);
      if (a === decided) return decided;
      const b = boolOperand(right(frame), range);
      if (b === decided) return decided;
      const unknown = joined([a, b].filter(isCelUnknown));
      if (unknown) return unknown;
      return isCelError(a) ? a : b;
    };
  }

  /** `has(a.b)`: what `b` holds is read, so a member not known to be there is unknown. */
  protected override hasStep(node: Extract<CelNode, { kind: "call" }>, scope: Binding | undefined): CelStep {
    const presence = super.hasStep(node, scope);
    const { operand, field } = node.args[0] as Extract<CelNode, { kind: "select" }>;
    const { range } = node;
    const member = this.compile({ kind: "select", operand, field, fieldRange: range, optional: true, quoted: false, range }, scope);
    return (frame) => {
      const held = member(frame);
      return isCelUnknown(held) ? held : presence(frame);
    };
  }

  /** `cel.bind(n, v, body)`: an unknown `v` is bound, since the body may not read it. */
  protected override bindStep(node: Extract<CelNode, { kind: "receiverCall" }>, scope: Binding | undefined): CelStep {
    const binding = namespaceMacroBinding("cel", node.name, node.args.length);
    const name = binding && node.args[binding.variables[0]!];
    if (name?.kind !== "ident") return super.bindStep(node, scope);
    const value = this.compile(node.args[1]!, scope);
    const slot = this.slots++;
    const body = this.compile(node.args[2]!, { name: name.name, slot, outer: scope });
    const { range } = node;
    return (frame) => {
      const held = value(frame);
      const refused = failureOf(held) ?? asyncValueRefused(held, range);
      if (refused) return refused;
      frame.slots[slot] = held;
      return body(frame);
    };
  }

  protected override comprehensionStep(node: Extract<CelNode, { kind: "receiverCall" }>, scope: Binding | undefined): CelStep {
    const binding = receiverMacroBinding(node.name, node.args.length);
    const unanswered: Unanswered = [];
    const scoped = binding?.scopedArguments ?? [];
    scoped.forEach((at, i) =>
      // All but the last of a transform's scoped arguments is its filter.
      this.bodies.set(node.args[at]!, { unanswered, neutral: i === scoped.length - 1 ? NEUTRAL_ANSWERS[node.name]! : false }),
    );
    const run = super.comprehensionStep(node, scope);
    const decided = node.name === "all" ? false : node.name === "exists" ? true : undefined;
    return (frame) => {
      unanswered.push([]);
      let answered: CelValue;
      let left: CelUnknown[];
      try {
        answered = run(frame);
      } finally {
        left = unanswered.pop()!;
      }
      if (left.length === 0 || (decided !== undefined && answered === decided)) return answered;
      // No element decides `all` or `exists` but one not known still may; anything else
      // reads every element, so one failing fails it.
      return (decided === undefined ? failureOf(answered) : undefined) ?? joined(left)!;
    };
  }
}
