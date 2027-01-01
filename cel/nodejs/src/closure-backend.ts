/**
 * The closure backend: a tree compiled into nested closures, with **no `eval`, no
 * `new Function` and no disk**.
 *
 * Everything an expression's shape decides is decided once, at compile time — which name
 * is a bound slot, which select is a dotted activation read, which call is a macro — so
 * evaluating is calling closures over a frame. Semantics are not here: every operator and
 * function is the runtime library's (`runtime-library.ts`), every comprehension is
 * `comprehension-runtime.ts`, every member read, name read and call-site dispatch is
 * `backend-runtime.ts`. The emitter (`js-emitter.ts`) emits calls into exactly those, which
 * is the only way two backends can be held to one answer.
 */

import { celMapFromEntries } from "./cel-map-value.js";
import { splitDeclaredChain } from "./declared-chain.js";
import type { CelValue } from "./cel-value.js";
import {
  celError,
  asyncValueRefused,
  celNone,
  celSome,
  celUint,
  isCelError,
  isCelOptional,
  literalValue,
} from "./cel-value.js";
import {
  celAll,
  celExists,
  celExistsOne,
  celExistsOnePairs,
  celExistsPairs,
  celAllPairs,
  celFilter,
  celMapComprehension,
  celTransformList,
  celTransformMap,
  celTransformMapEntry,
  type ComprehensionPairBody,
} from "./comprehension-runtime.js";
import { boundNames, namespaceMacroBinding, receiverMacroBinding } from "./comprehension-bindings.js";
import { isMacroCall } from "./macro-check.js";
import { celIterable, celIterablePairs } from "./member-read.js";
import type { CelStep, CompileTarget, MemberReads } from "./backend-runtime.js";
import {
  boolOperand,
  callSiteOf,
  CelCompileError,
  constructionSiteOf,
  memberReadsOf,
  namespaceCall,
  plainMemberChain,
  optionalEntry,
  prefixCandidates,
  readName,
} from "./backend-runtime.js";
import { optionalOfNonZero } from "./runtime-library.js";
import type { CallForm } from "./signature.js";
import type { CelNode, CelSelectNode, SourceRange } from "./syntax-tree.js";

export interface CompiledTree {
  readonly step: CelStep;
  /** How many binding slots a frame needs. */
  readonly slots: number;
}

/** A name bound by a macro, and the slot its value lives in. */
export interface Binding {
  readonly name: string;
  readonly slot: number;
  readonly outer: Binding | undefined;
}

function boundSlot(scope: Binding | undefined, name: string): number | undefined {
  for (let at = scope; at; at = at.outer) if (at.name === name) return at.slot;
  return undefined;
}

export function compileTree(root: CelNode, target: CompileTarget): CompiledTree {
  const compiler = new Compiler(target);
  const step = compiler.compile(root, undefined);
  return { step, slots: compiler.slots };
}

/** The lowering of a tree into steps, which a partial evaluation (`partial-evaluation.ts`) refines. */
export class Compiler {
  slots = 0;

  /** The seam's member reads with this environment's host fields bound — the very
   *  functions the emitter's runtime hands a loaded module. */
  protected readonly reads: MemberReads;

  constructor(private readonly target: CompileTarget) {
    this.reads = memberReadsOf(target);
  }

  compile(node: CelNode, scope: Binding | undefined): CelStep {
    switch (node.kind) {
      case "literal":
        return constantStep(literalValue(node.literal));
      case "ident":
        return this.identStep(node, scope);
      case "list":
        return this.listStep(node, scope);
      case "map":
        return this.mapStep(node, scope);
      case "struct":
        return this.structStep(node, scope);
      case "select":
        return this.selectStep(node, scope);
      case "index":
        return this.indexStep(node, scope);
      case "unary":
        return this.callStep(node.operator, "global", [this.compile(node.operand, scope)], node.range);
      case "binary":
        return this.binaryStep(node, scope);
      case "conditional":
        return this.conditionalStep(node, scope);
      case "call":
      case "receiverCall":
        return this.anyCallStep(node, scope);
      case "qcall":
        return this.qualifiedCallStep(node, scope);
      case "unparsed":
        throw new CelCompileError("the expression could not be read whole, so it cannot be compiled");
    }
  }

  // --- names --------------------------------------------------------------

  private identStep(node: Extract<CelNode, { kind: "ident" }>, scope: Binding | undefined): CelStep {
    if (!node.absolute) {
      const slot = boundSlot(scope, node.name);
      if (slot !== undefined) return (frame) => frame.slots[slot]!;
    }
    const { name, range } = node;
    const { constants } = this.target;
    return (frame) => readName(frame.activation, constants, name, range, frame.costBudget);
  }

  /**
   * A chain of plain member names rooted at a free name: one activation lookup over the
   * longest declared prefix, the rest read through the seam. The checker resolves the
   * same chain the same way, so a host holding `a.b.c` reads that name and one holding
   * only `a.b` reads the map's entry.
   */
  private qualifiedChainStep(segments: readonly string[], range: SourceRange): CelStep {
    const { constants, declares } = this.target;
    // **A DECLARED chain splits at compile time**, through the same function the checker
    // splits it with (`declared-chain.ts`), so evaluation performs exactly one activation
    // read and then member reads — no search over prefixes, and no chance of reading a
    // different name than the one the checker typed. A declared name the activation does not
    // hold is `no_such_variable` for THAT name: falling back to a shorter prefix would read a
    // value of a name the host did not mean.
    const declaredSplit = splitDeclaredChain(segments, declares);
    if (declaredSplit) {
      const { name, rest } = declaredSplit;
      const { readNameChain } = this.reads;
      return (frame) => readNameChain(frame.activation, constants, name, rest, range, frame.costBudget);
    }
    // Nothing declares a prefix of this chain, so there is nothing to split it on and the
    // checker has no opinion either: the activation is searched, longest prefix first. Every
    // conformance row that binds a dotted key reads this way.
    const candidates = prefixCandidates(segments);
    const written = segments.join(".");
    const { searchNameChain } = this.reads;
    return (frame) => searchNameChain(frame.activation, constants, candidates, written, range, frame.costBudget);
  }

  // --- aggregates ---------------------------------------------------------

  private listStep(node: Extract<CelNode, { kind: "list" }>, scope: Binding | undefined): CelStep {
    const elements = node.elements.map((element) => ({
      step: this.compile(element.value, scope),
      optional: element.optional,
    }));
    const { range } = node;
    return (frame) => {
      const out: CelValue[] = [];
      for (const element of elements) {
        const value = element.step(frame);
        if (isCelError(value)) return value;
        if (!element.optional) {
          out.push(value);
          continue;
        }
        const held = optionalEntry(value, range);
        if (isCelError(held)) return held;
        // An absent optional entry leaves no element: the aggregate shrinks, which is
        // the whole reason to write one.
        if (held.present) out.push(held.held as CelValue);
      }
      return out;
    };
  }

  private mapStep(node: Extract<CelNode, { kind: "map" }>, scope: Binding | undefined): CelStep {
    const entries = node.entries.map((entry) => ({
      key: this.compile(entry.key, scope),
      value: this.compile(entry.value, scope),
      optional: entry.optional,
    }));
    const { range } = node;
    return (frame) => {
      // Flat — key, value, key, value — so a literal of n entries costs one allocation
      // rather than one per entry. The emitter writes the same call.
      const flat: CelValue[] = [];
      for (const entry of entries) {
        const key = entry.key(frame);
        if (isCelError(key)) return key;
        const value = entry.value(frame);
        if (isCelError(value)) return value;
        if (!entry.optional) {
          flat.push(key, value);
          continue;
        }
        const held = optionalEntry(value, range);
        if (isCelError(held)) return held;
        if (held.present) flat.push(key, held.held as CelValue);
      }
      return celMapFromEntries(flat, range);
    };
  }

  /**
   * A construction: each field's value in source order, the first error carried out, an
   * absent optional entry leaving its field unset — then the site builds the value.
   */
  private structStep(node: Extract<CelNode, { kind: "struct" }>, scope: Binding | undefined): CelStep {
    const entries = node.entries.map((entry) => ({
      step: this.compile(entry.value, scope),
      optional: entry.optional,
    }));
    const { range } = node;
    const site = constructionSiteOf(
      this.target,
      node.typeName,
      node.entries.map((entry) => entry.field),
      node.entries.map((entry) => entry.value.range),
      range,
    );
    return (frame) => {
      const values: (CelValue | undefined)[] = new Array<CelValue | undefined>(entries.length);
      for (let at = 0; at < entries.length; at += 1) {
        const entry = entries[at]!;
        const value = entry.step(frame);
        if (isCelError(value)) return value;
        if (!entry.optional) {
          values[at] = value;
          continue;
        }
        const held = optionalEntry(value, range);
        if (isCelError(held)) return held;
        values[at] = held.present ? (held.held as CelValue) : undefined;
      }
      return site.build(values);
    };
  }

  // --- member reads -------------------------------------------------------

  private selectStep(node: CelSelectNode, scope: Binding | undefined): CelStep {
    const chain = plainMemberChain(node, (name) => boundSlot(scope, name) !== undefined);
    if (chain) return this.qualifiedChainStep(chain, node.range);
    const operand = this.compile(node.operand, scope);
    const { field, optional, range } = node;
    const { readThrough } = this.reads;
    return (frame) => {
      const held = operand(frame);
      if (isCelError(held)) return held;
      return readThrough(held, field, optional, range, frame.costBudget);
    };
  }

  private indexStep(node: Extract<CelNode, { kind: "index" }>, scope: Binding | undefined): CelStep {
    const operand = this.compile(node.operand, scope);
    const index = this.compile(node.index, scope);
    const { optional, range } = node;
    const { readThrough } = this.reads;
    return (frame) => {
      const held = operand(frame);
      if (isCelError(held)) return held;
      const key = index(frame);
      if (isCelError(key)) return key;
      return readThrough(held, key, optional, range, frame.costBudget);
    };
  }

  // --- operators ----------------------------------------------------------

  /**
   * `&&` and `||` carry an error-valued operand through: `false && <error>` is `false`
   * and `true || <error>` is `true`, whichever side the error is on. That is why a CEL
   * error is a value — an exception thrown where it was found could not be discarded
   * here.
   */
  protected binaryStep(node: Extract<CelNode, { kind: "binary" }>, scope: Binding | undefined): CelStep {
    if (node.operator !== "&&" && node.operator !== "||") {
      return this.callStep(
        node.operator,
        "global",
        [this.compile(node.left, scope), this.compile(node.right, scope)],
        node.range,
      );
    }
    const left = this.compile(node.left, scope);
    const right = this.compile(node.right, scope);
    const { range } = node;
    const decided = node.operator === "&&" ? false : true;
    return (frame) => {
      const a = boolOperand(left(frame), range);
      if (a === decided) return decided;
      const b = boolOperand(right(frame), range);
      if (b === decided) return decided;
      if (isCelError(a)) return a;
      if (isCelError(b)) return b;
      return !decided;
    };
  }

  protected conditionalStep(
    node: Extract<CelNode, { kind: "conditional" }>,
    scope: Binding | undefined,
  ): CelStep {
    const condition = this.compile(node.condition, scope);
    const whenTrue = this.compile(node.whenTrue, scope);
    const whenFalse = this.compile(node.whenFalse, scope);
    const { range } = node;
    return (frame) => {
      const held = boolOperand(condition(frame), range);
      if (isCelError(held)) return held;
      return held ? whenTrue(frame) : whenFalse(frame);
    };
  }

  // --- calls --------------------------------------------------------------

  private anyCallStep(
    node: Extract<CelNode, { kind: "call" | "receiverCall" }>,
    scope: Binding | undefined,
  ): CelStep {
    // The same question the checker asks, in the same place: a macro is not a function,
    // and it is recognised before any overload is looked for.
    if (isMacroCall(node)) return this.macroStep(node, scope);
    const form: CallForm = node.kind === "call" ? "global" : "receiver";
    const args = [
      ...(node.kind === "receiverCall" ? [this.compile(node.receiver, scope)] : []),
      ...node.args.map((argument) => this.compile(argument, scope)),
    ];
    return this.callStep(node.name, form, args, node.range);
  }

  /**
   * One dispatch: evaluate the arguments, carry the first error out, then hand the values
   * to the site **positionally**, which resolves the overload on their own types. The arity
   * is the dispatch key's and known at compile time, so the step is chosen once here and no
   * argument array is built per call — the same choice the emitter writes into its text.
   */
  private callStep(name: string, form: CallForm, args: readonly CelStep[], range: SourceRange): CelStep {
    const site = callSiteOf(this.target, name, form, range);
    const [first, second, third, fourth] = args;
    switch (args.length) {
      case 0:
        return (frame) => site.call0(frame);
      case 1:
        return (frame) => {
          const a = first!(frame);
          return isCelError(a) ? a : site.call1(frame, a);
        };
      case 2:
        return (frame) => {
          const a = first!(frame);
          if (isCelError(a)) return a;
          const b = second!(frame);
          return isCelError(b) ? b : site.call2(frame, a, b);
        };
      case 3:
        return (frame) => {
          const a = first!(frame);
          if (isCelError(a)) return a;
          const b = second!(frame);
          if (isCelError(b)) return b;
          const c = third!(frame);
          return isCelError(c) ? c : site.call3(frame, a, b, c);
        };
      case 4:
        return (frame) => {
          const a = first!(frame);
          if (isCelError(a)) return a;
          const b = second!(frame);
          if (isCelError(b)) return b;
          const c = third!(frame);
          if (isCelError(c)) return c;
          const d = fourth!(frame);
          return isCelError(d) ? d : site.call4(frame, a, b, c, d);
        };
      default: {
        // A call written wider than any signature may be. Its arguments are still evaluated
        // in order, so an error in one carries out ahead of the refusal.
        const count = args.length;
        return (frame) => {
          const values: CelValue[] = new Array<CelValue>(count);
          for (let at = 0; at < count; at += 1) {
            const held = args[at]!(frame);
            if (isCelError(held)) return held;
            values[at] = held;
          }
          return site.call(values, frame);
        };
      }
    }
  }

  private qualifiedCallStep(
    node: Extract<CelNode, { kind: "qcall" }>,
    scope: Binding | undefined,
  ): CelStep {
    const args = node.args.map((argument) => this.compile(argument, scope));
    const { namespace, name, range } = node;
    return (frame) => {
      const implementation = frame.namespaceFunction?.(namespace, name);
      if (!implementation) {
        return celError(
          "unbound_function",
          `unbound function '${namespace}.${name}' — nothing is bound under that name here`,
          range,
        );
      }
      const values: CelValue[] = [];
      for (const step of args) {
        const value = step(frame);
        if (isCelError(value)) return value;
        values.push(value);
      }
      return namespaceCall(implementation, values, range, frame);
    };
  }

  // --- macros -------------------------------------------------------------

  /**
   * Lowering a macro. There is no comprehension node to lower *to*: the macro's meaning
   * is a call into the comprehension runtime with the body as a closure, which is the
   * same shape the emitter produces.
   */
  private macroStep(
    node: Extract<CelNode, { kind: "call" | "receiverCall" }>,
    scope: Binding | undefined,
  ): CelStep {
    if (node.kind === "call") return this.hasStep(node, scope);
    const receiver = node.receiver;
    if (receiver.kind === "ident" && receiver.name === "cel" && node.name === "bind") {
      return this.bindStep(node, scope);
    }
    if (receiver.kind === "ident" && receiver.name === "optional") {
      return this.optionalNamespaceStep(node, scope);
    }
    if ((node.name === "optMap" || node.name === "optFlatMap") && node.args.length === 2) {
      return this.optionalBindingStep(node, scope);
    }
    return this.comprehensionStep(node, scope);
  }

  /** `has(a.b)` — presence, which a missing key answers `false` rather than erroring. */
  protected hasStep(node: Extract<CelNode, { kind: "call" }>, scope: Binding | undefined): CelStep {
    const argument = node.args[0]!;
    if (argument.kind !== "select") {
      throw new CelCompileError("has() asks about a member, so its argument ends in a select");
    }
    const operand = this.compile(argument.operand, scope);
    const { field } = argument;
    const { range } = node;
    const { hasMember } = this.reads;
    return (frame) => {
      const held = operand(frame);
      if (isCelError(held)) return held;
      return hasMember(held, field, range, frame.costBudget);
    };
  }

  protected bindStep(
    node: Extract<CelNode, { kind: "receiverCall" }>,
    scope: Binding | undefined,
  ): CelStep {
    const binding = namespaceMacroBinding("cel", node.name, node.args.length);
    if (!binding) {
      throw new CelCompileError("cel.bind(name, value, body) takes a name, its value and a body");
    }
    const name = node.args[binding.variables[0]!]!;
    if (name.kind !== "ident") throw new CelCompileError("cel.bind binds a name");
    const value = this.compile(node.args[1]!, scope);
    const slot = this.slots++;
    const body = this.compile(node.args[2]!, { name: name.name, slot, outer: scope });
    const { range } = node;
    return (frame) => {
      const held = value(frame);
      if (isCelError(held)) return held;
      // A name is bound to a VALUE, so a value that must be awaited is refused here rather
      // than inside the body, where every read of the name would meet it again.
      const refused = asyncValueRefused(held, range);
      if (refused) return refused;
      frame.slots[slot] = held;
      return body(frame);
    };
  }

  /** `optional.of(v)`, `optional.ofNonZeroValue(v)` and `optional.none()`. */
  private optionalNamespaceStep(
    node: Extract<CelNode, { kind: "receiverCall" }>,
    scope: Binding | undefined,
  ): CelStep {
    if (node.name === "none") return constantStep(celNone());
    if (node.args.length !== 1) {
      throw new CelCompileError(`optional.${node.name}(value) takes one argument`);
    }
    const value = this.compile(node.args[0]!, scope);
    const nonZero = node.name === "ofNonZeroValue";
    return (frame) => {
      const held = value(frame);
      if (isCelError(held)) return held;
      return nonZero ? optionalOfNonZero(held) : celSome(held);
    };
  }

  /** `opt.optMap(v, body)` wraps what the body answers; `optFlatMap` does not. */
  private optionalBindingStep(
    node: Extract<CelNode, { kind: "receiverCall" }>,
    scope: Binding | undefined,
  ): CelStep {
    const name = node.args[0]!;
    if (name.kind !== "ident") throw new CelCompileError(`${node.name} binds a name`);
    const receiver = this.compile(node.receiver, scope);
    const slot = this.slots++;
    const body = this.compile(node.args[1]!, { name: name.name, slot, outer: scope });
    const wrap = node.name === "optMap";
    const { range } = node;
    return (frame) => {
      const held = receiver(frame);
      if (isCelError(held)) return held;
      if (!isCelOptional(held)) {
        return celError("no_matching_overload", `${JSON.stringify(node.name)} reads an optional`, range);
      }
      if (!held.present) return celNone();
      // A host may hand over the optional itself, so what it HOLDS is a door of its own.
      const refused = asyncValueRefused(held.held, range);
      if (refused) return refused;
      frame.slots[slot] = held.held as CelValue;
      const answered = body(frame);
      if (isCelError(answered)) return answered;
      if (wrap) return celSome(answered);
      if (isCelOptional(answered)) return answered;
      return celError("no_matching_overload", "optFlatMap's body answers an optional", range);
    };
  }

  protected comprehensionStep(
    node: Extract<CelNode, { kind: "receiverCall" }>,
    scope: Binding | undefined,
  ): CelStep {
    const binding = receiverMacroBinding(node.name, node.args.length);
    if (!binding) throw new CelCompileError(`${node.name} is not a comprehension`);
    const names = boundNames(node.args, binding);
    if (!names) throw new CelCompileError(`${node.name} binds a name`);
    if (names.length === 2) return this.pairComprehensionStep(node, names, binding.scopedArguments, scope);
    const receiver = this.compile(node.receiver, scope);
    const slot = this.slots++;
    const inner: Binding = { name: names[0]!, slot, outer: scope };
    const scoped = binding.scopedArguments.map((at) => this.compile(node.args[at]!, inner));
    const { range } = node;
    const macro = node.name;
    return (frame) => {
      const held = receiver(frame);
      if (isCelError(held)) return held;
      const elements = celIterable(held, range, frame.costBudget);
      if (isCelError(elements)) return elements;
      const run = (step: CelStep) => (element: CelValue) => {
        frame.slots[slot] = element;
        return step(frame);
      };
      const { costBudget } = frame;
      switch (macro) {
        case "all":
          return celAll(elements, run(scoped[0]!), range, costBudget);
        case "exists":
          return celExists(elements, run(scoped[0]!), range, costBudget);
        case "exists_one":
          return celExistsOne(elements, run(scoped[0]!), range, costBudget);
        case "filter":
          return celFilter(elements, run(scoped[0]!), range, costBudget);
        default:
          return scoped.length === 2
            ? celMapComprehension(elements, run(scoped[1]!), run(scoped[0]!), range, costBudget)
            : celMapComprehension(elements, run(scoped[0]!), undefined, range, costBudget);
      }
    };
  }

  /** A two-variable comprehension: an index and element, or a key and value, per step. */
  private pairComprehensionStep(
    node: Extract<CelNode, { kind: "receiverCall" }>,
    names: readonly string[],
    scopedArguments: readonly number[],
    scope: Binding | undefined,
  ): CelStep {
    if (names[0] === names[1]) throw new CelCompileError(`${node.name} binds two names, and both are ${names[0]}`);
    const receiver = this.compile(node.receiver, scope);
    const first = this.slots++;
    const second = this.slots++;
    const inner: Binding = { name: names[1]!, slot: second, outer: { name: names[0]!, slot: first, outer: scope } };
    const scoped = scopedArguments.map((at) => this.compile(node.args[at]!, inner));
    const { range } = node;
    const macro = node.name;
    return (frame) => {
      const held = receiver(frame);
      if (isCelError(held)) return held;
      const pairs = celIterablePairs(held, range, frame.costBudget);
      if (isCelError(pairs)) return pairs;
      const run =
        (step: CelStep): ComprehensionPairBody =>
        (key, value) => {
          frame.slots[first] = key;
          frame.slots[second] = value;
          return step(frame);
        };
      const { costBudget } = frame;
      const transform = run(scoped.at(-1)!);
      const filter = scoped.length === 2 ? run(scoped[0]!) : undefined;
      switch (macro) {
        case "all":
          return celAllPairs(pairs, transform, range, costBudget);
        case "exists":
          return celExistsPairs(pairs, transform, range, costBudget);
        case "existsOne":
        case "exists_one":
          return celExistsOnePairs(pairs, transform, range, costBudget);
        case "transformList":
          return celTransformList(pairs, transform, filter, range, costBudget);
        case "transformMap":
          return celTransformMap(pairs, transform, filter, range, costBudget);
        default:
          return celTransformMapEntry(pairs, transform, filter, range, costBudget);
      }
    };
  }
}

// --- the pieces the steps are built from ------------------------------------

function constantStep(value: CelValue): CelStep {
  return () => value;
}
