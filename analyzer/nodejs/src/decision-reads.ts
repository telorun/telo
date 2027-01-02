/**
 * What a value decided before boot reads — an `!if`'s condition, a `!switch`'s
 * selector, an import binding feeding one — each name classified by the one
 * decidability rule: a module input read through one of the three projections
 * (its whole value, a member, or its presence), one of the module's needs or a
 * field of one read through the same three, the presence of a name in its
 * `resources` record, which only a resource input makes decidable, a
 * `module.<field>`, a module
 * function call (its arguments classified as reads of their own; a body sees
 * only its parameters, so the call reads nothing else), or an open read nothing
 * before boot can know. Whether an input read is a dimension is the module's
 * declaration's to say (`configuration-dimensions.ts`), and whether a call can
 * be evaluated before boot is its callee's (`choice-scope.ts`); this reads the
 * expression alone.
 *
 * Browser-safe.
 */
import { boundNames, parseExpression, receiverMacroBinding } from "@telorun/cel";
import { wrapCelAst, type CelNode } from "./cel-ast.js";

/** The two module-input namespaces a projection reads. */
export type InputBlock = "variables" | "secrets";

/** What a projection reads: a module input, one of the module's needs — where
 *  only its presence and a member of one of its fields can be decided before
 *  boot — or its `resources` record, where only a resource input's presence can. */
export type ReadBlock = InputBlock | "needs" | "resources";

/** How a read reaches its input. */
export type Projection = "whole" | "member" | "presence";

/** An input read through one of the three projections. */
export interface InputRead {
  readonly input: ReadBlock;
  readonly name: string;
  readonly projection: Projection;
  /** For a `needs` read: the field read whole or by presence
   *  (`needs.databaseAccess.url`), or whose member a `member` projection reads
   *  (`needs.databaseAccess.url.scheme`). */
  readonly field?: string;
  /** The member read, for a `member` projection. */
  readonly member?: string;
  /** The chain as written (`secrets.databaseUrl.scheme`). */
  readonly chain: string;
}

/** One name an expression reads, classified. */
export type DecisionRead =
  | { readonly class: "input"; readonly read: InputRead }
  | { readonly class: "module"; readonly field: string; readonly chain: string }
  /** A module function call (`Self.isProd(…)`), by its qualified name. */
  | { readonly class: "call"; readonly qualified: string }
  /** A read nothing before boot can know: a resource's published state, a
   *  port, a request, an input read past a projection. `through` is the plain
   *  chain holding all it takes — for one past an optional member or an index,
   *  up to the name that is written (`self.?debug` through `self.debug`).
   *  `presence` for one that only asks whether a member is there. */
  | { readonly class: "open"; readonly chain: string; readonly named?: NamedRead; readonly through: readonly string[]; readonly presence?: PresenceTest };

/** A read of what the module itself is given before boot: an input, a need, or
 *  a `module.<field>`. */
export type ModuleRead = Extract<DecisionRead, { class: "input" | "module" }>;

/** What an open read names beneath its root, however it is spelled
 *  (`resources.site.url`, `resources.?site`, `resources["site"]`). */
export interface NamedRead {
  readonly root: string;
  readonly name: string;
  /** The root and the name as the expression spells them. */
  readonly written: string;
}

/** `has(a.b)` or `'b' in a`, which reads whether `a` holds `b` and never the
 *  value it holds. */
export interface PresenceTest {
  /** `a`, as the names of its chain. */
  readonly of: readonly string[];
  /** `b`. */
  readonly member: string;
  /** Where the test stands in the source. */
  readonly range: readonly [number, number];
  /** Written `'b' in a`, which over a list asks for an item instead. */
  readonly membership: boolean;
}

export interface DecisionExpression {
  readonly source: string;
  readonly reads: readonly DecisionRead[];
  /** The engine's syntax refusal, when the text does not parse. */
  readonly parseError?: string;
}

/** What an open read takes of a module input or a need, as the read of it that
 *  holds all of that; undefined where it names neither. */
export function inputReadThrough(read: Extract<DecisionRead, { class: "open" }>): InputRead | undefined {
  const [root, name, third, fourth] = read.through;
  if (name === undefined) return undefined;
  const { length } = read.through;
  if (INPUT_BLOCKS.has(root!)) {
    return {
      input: root as InputBlock,
      name,
      ...(length === 3 ? { projection: "member" as const, member: third!, chain: `${root}.${name}.${third}` } : { projection: "whole" as const, chain: `${root}.${name}` }),
    };
  }
  if (root !== NEEDS) return undefined;
  return {
    input: NEEDS,
    name,
    ...(third !== undefined ? { field: third } : {}),
    ...(length === 4
      ? { projection: "member" as const, member: fourth!, chain: read.through.join(".") }
      : { projection: "whole" as const, chain: read.through.slice(0, 3).join(".") }),
  };
}

const INPUT_BLOCKS: ReadonlySet<string> = new Set(["variables", "secrets"]);
const NEEDS = "needs";
const RESOURCES = "resources";

/** `source` with each test read from the name its answer — known or not — is
 *  bound by in `activation`. */
export function withPresenceRead(
  source: string,
  tests: readonly { readonly test: PresenceTest; readonly answer: unknown }[],
  activation: Record<string, unknown>,
): string {
  return [...tests]
    .sort((a, b) => b.test.range[0] - a.test.range[0])
    .reduce((text, { test, answer }, i) => {
      const name = `__presence${i}`;
      activation[name] = answer;
      return `${text.slice(0, test.range[0])}${name}${text.slice(test.range[1])}`;
    }, source);
}

/** Every name `source` reads, classified. */
export function readDecisionExpression(source: string): DecisionExpression {
  const parsed = parseExpression(source);
  const diagnostic = parsed.diagnostics[0];
  if (diagnostic) return { source, reads: [], parseError: diagnostic.message };
  const reads: DecisionRead[] = [];
  visit(wrapCelAst(parsed.root, 0), reads, new Set());
  return { source, reads };
}

/** Whether `source` reads nothing but its module's own inputs, needs and names, which
 *  a module instance settles before it creates a resource. */
export function readsOnlyInputs(source: string): boolean {
  const { reads, parseError } = readDecisionExpression(source);
  return parseError === undefined && reads.every((read) => read.class === "module" || (read.class === "input" && read.read.input !== RESOURCES));
}

/** The dotted chain a node names (`a.b.c`), or undefined. */
function chainOf(node: CelNode): string[] | undefined {
  if (node.kind === "ident") return [node.name];
  if (node.kind === "member" && !node.optional) {
    const parent = chainOf(node.target);
    return parent ? [...parent, node.property] : undefined;
  }
  return undefined;
}

function isNullLiteral(node: CelNode): boolean {
  return node.kind === "literal" && node.value === null;
}

function classifyChain(chain: readonly string[], bound: ReadonlySet<string>, reads: DecisionRead[]): void {
  const [root, ...rest] = chain;
  if (bound.has(root!)) return;
  const text = chain.join(".");
  if (INPUT_BLOCKS.has(root!)) {
    if (rest.length === 1) {
      reads.push({ class: "input", read: { input: root as InputBlock, name: rest[0]!, projection: "whole", chain: text } });
      return;
    }
    if (rest.length === 2) {
      reads.push({
        class: "input",
        read: { input: root as InputBlock, name: rest[0]!, projection: "member", member: rest[1]!, chain: text },
      });
      return;
    }
    reads.push({ class: "open", chain: text, through: chain });
    return;
  }
  if (root === "module") {
    reads.push({ class: "module", field: rest[0] ?? "", chain: text });
    return;
  }
  if (root === NEEDS && rest.length >= 1 && rest.length <= 3) {
    const [name, field, member] = rest as [string, string | undefined, string | undefined];
    reads.push({
      class: "input",
      read: {
        input: NEEDS,
        name,
        projection: member === undefined ? "whole" : "member",
        ...(field !== undefined ? { field } : {}),
        ...(member !== undefined ? { member } : {}),
        chain: text,
      },
    });
    return;
  }
  reads.push({ class: "open", chain: text, through: chain, ...named(root!, rest[0], `${root}.${rest[0]}`) });
}

const named = (root: string, name: string | undefined, written: string): { named?: NamedRead } =>
  name === undefined ? {} : { named: { root, name, written } };

/** The member an optional member or an index names, when it is written. */
function memberPast(node: Extract<CelNode, { kind: "member" | "index" }>): readonly string[] {
  if (node.kind === "member") return [node.property];
  return node.index.kind === "literal" && typeof node.index.value === "string" ? [node.index.value] : [];
}

/** What a read past an optional member or an index names beneath its root. */
function namedPast(node: Extract<CelNode, { kind: "member" | "index" }>, base: readonly string[]): { named?: NamedRead } {
  const root = base[0]!;
  if (base.length > 1) return named(root, base[1], `${root}.${base[1]}`);
  if (node.kind === "member") return named(root, node.property, `${root}.?${node.property}`);
  const index = node.index.kind === "literal" && typeof node.index.value === "string" ? node.index.value : undefined;
  return named(root, index, `${root}[${node.optional ? "?" : ""}${JSON.stringify(index)}]`);
}

/** A bare chain whose presence `== null` / `!= null` tests: a module input, a
 *  need or a field of one, or a name in the module's `resources` record. */
function isPresenceSubject(chain: readonly string[] | undefined, bound: ReadonlySet<string>): boolean {
  if (!chain || bound.has(chain[0]!)) return false;
  if (chain[0] === NEEDS) return chain.length === 2 || chain.length === 3;
  return chain.length === 2 && (INPUT_BLOCKS.has(chain[0]!) || chain[0] === RESOURCES);
}

/** The presence test `node` is, of a value that is no input, need or resource of
 *  the module and not its identity. */
function presenceTestOf(node: CelNode, bound: ReadonlySet<string>): { readonly chain: readonly string[]; readonly test: PresenceTest } | undefined {
  const tested = (of: readonly string[] | undefined, member: string, chain: readonly string[] | undefined, membership: boolean) => {
    if (!of || bound.has(of[0]!) || INPUT_BLOCKS.has(of[0]!) || of[0] === "module" || of[0] === NEEDS || of[0] === RESOURCES) return undefined;
    return { chain: chain!, test: { of, member, range: node.range, membership } };
  };
  if (node.kind === "call" && node.name === "has" && node.args.length === 1) {
    const chain = chainOf(node.args[0]!);
    return chain && chain.length > 1 ? tested(chain.slice(0, -1), chain[chain.length - 1]!, chain, false) : undefined;
  }
  if (node.kind === "binary" && node.op === "in" && node.left.kind === "literal" && typeof node.left.value === "string") {
    const of = chainOf(node.right);
    return tested(of, node.left.value, of, true);
  }
  return undefined;
}

function visit(node: CelNode, reads: DecisionRead[], bound: ReadonlySet<string>): void {
  const presence = presenceTestOf(node, bound);
  if (presence) {
    const { chain, test } = presence;
    reads.push({ class: "open", chain: chain.join("."), through: chain, presence: test, ...named(chain[0]!, chain[1], `${chain[0]}.${chain[1]}`) });
    return;
  }
  const chain = chainOf(node);
  if (chain) {
    classifyChain(chain, bound, reads);
    return;
  }
  switch (node.kind) {
    case "literal":
      return;
    case "member":
    case "index": {
      // A read past an optional member or an index names no projection.
      const base = node.kind === "member" ? node.target : node.target;
      const baseChain = chainOf(base);
      if (baseChain && !bound.has(baseChain[0]!)) {
        reads.push({
          class: "open",
          chain: `${baseChain.join(".")}${node.kind === "member" ? `.?${node.property}` : "[…]"}`,
          ...namedPast(node, baseChain),
          through: [...baseChain, ...memberPast(node)],
        });
      } else {
        visit(base, reads, bound);
      }
      if (node.kind === "index") visit(node.index, reads, bound);
      return;
    }
    case "binary": {
      // `<input> == null` / `!= null` is the presence projection.
      if (node.op === "==" || node.op === "!=") {
        const [subject, other] = isNullLiteral(node.right)
          ? [node.left, node.right]
          : isNullLiteral(node.left)
            ? [node.right, node.left]
            : [undefined, undefined];
        const subjectChain = subject ? chainOf(subject) : undefined;
        if (other && isPresenceSubject(subjectChain, bound)) {
          reads.push({
            class: "input",
            read: {
              input: subjectChain![0] as ReadBlock,
              name: subjectChain![1]!,
              projection: "presence",
              ...(subjectChain!.length === 3 ? { field: subjectChain![2]! } : {}),
              chain: subjectChain!.join("."),
            },
          });
          return;
        }
      }
      visit(node.left, reads, bound);
      visit(node.right, reads, bound);
      return;
    }
    case "unary":
      visit(node.operand, reads, bound);
      return;
    case "ternary":
      visit(node.cond, reads, bound);
      visit(node.then, reads, bound);
      visit(node.else, reads, bound);
      return;
    case "list":
      for (const item of node.items) visit(item, reads, bound);
      return;
    case "map":
      for (const entry of node.entries) {
        visit(entry.key, reads, bound);
        visit(entry.value, reads, bound);
      }
      return;
    case "struct":
      for (const entry of node.entries) visit(entry.value, reads, bound);
      return;
    case "call":
      for (const arg of node.args) visit(arg, reads, bound);
      return;
    case "methodCall": {
      const receiver = node.receiver;
      // `cel.bind(name, init, body)`: `name` is a local.
      if (receiver.kind === "ident" && receiver.name === "cel" && node.name === "bind" && node.args.length === 3) {
        const name = node.args[0]!;
        visit(node.args[1]!, reads, bound);
        visit(node.args[2]!, reads, name.kind === "ident" ? new Set([...bound, name.name]) : bound);
        return;
      }
      // A comprehension binds its names over the arguments the engine's binding table scopes.
      const binding = receiverMacroBinding(node.name, node.args.length);
      const names = binding ? boundNames(node.args, binding) : undefined;
      if (binding && names) {
        visit(receiver, reads, bound);
        const inner = new Set([...bound, ...names]);
        for (const [at, arg] of node.args.entries()) {
          if (binding.variables.includes(at)) continue;
          visit(arg, reads, binding.scopedArguments.includes(at) ? inner : bound);
        }
        return;
      }
      // A call on a bare identifier that is no value names a module function.
      if (receiver.kind === "ident" && !bound.has(receiver.name) && !INPUT_BLOCKS.has(receiver.name) && receiver.name !== "module") {
        reads.push({ class: "call", qualified: `${receiver.name}.${node.name}` });
        for (const arg of node.args) visit(arg, reads, bound);
        return;
      }
      visit(receiver, reads, bound);
      for (const arg of node.args) visit(arg, reads, bound);
      return;
    }
    case "ident":
      return;
  }
}
