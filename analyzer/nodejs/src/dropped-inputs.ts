/**
 * THE INPUTS A KIND LEAVES OUT OF ITS ANCESTOR'S CONTRACT, and so the roots a
 * call of it never binds. An abstract whose `inputType` names `request` is
 * called with one, and its fields and what stands in it read the root of that
 * name; a kind below it whose nearest `inputType` is closed and does not name it
 * is called without. A template body that hands its `invoke:` entry `inputs:`
 * naming no `request` does the same to that entry, and a kind inheriting its
 * controller that hands it such `inputs:` does to itself.
 *
 * What a dropped input withholds, and where, is the scope rule's
 * (`CelScopeResolver`); this file reads the contracts and words the reason.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceDefinition } from "@telorun/sdk";
import { CONTEXT_EVAL } from "./context-eval.js";
import { CONTEXT_WITHHELD, WITHHELD_BY } from "./context-withheld.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { givenInputs } from "./entry-call.js";
import { ancestorChain, hasOwnControllerOrTemplate, type DefResolver } from "./extends-resolution.js";
import type { ContractScope } from "./invocation-contract.js";
import { recordingReads } from "./read-ledger.js";
import { OpenNodes, resolveSchemaReference, ROOT_PATH, SharedPaths, type NamedShapeLookup, type PathId } from "./schema-reference.js";
import { resolveTypeFieldToSchema } from "./type-field-schema.js";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

/** The members an input contract names, and whether it refuses every other. */
interface ContractMembers {
  readonly names: ReadonlySet<string>;
  readonly closed: boolean;
}

/** An input an ancestor's contract names and the kind's own leaves out. */
export interface DroppedInput {
  /** The nearest ancestor naming it. */
  readonly namedBy: ResourceDefinition;
  /** Set where the `inputs:` handed to that ancestor's controller leave it out,
   *  rather than a contract. */
  readonly omitted?: true;
  /** The definitions from the kind down to the one whose contract leaves it
   *  out: a binding of the name one of them writes is not the call's. */
  readonly below: readonly ResourceDefinition[];
}

const NOTHING: ReadonlyMap<string, DroppedInput> = new Map();

const inputTypeOf = (definition: ResourceDefinition): unknown => (definition as { inputType?: unknown }).inputType ?? undefined;

/** Each definition with its ancestors declaring an `inputType`, nearest first,
 *  itself included; read once per registration. */
const declarers = new WeakMap<DefinitionRegistry, { generation: number; of: WeakMap<ResourceDefinition, readonly ResourceDefinition[]> }>();

function declarersOf(definition: ResourceDefinition, defs: DefinitionRegistry, resolve: DefResolver): readonly ResourceDefinition[] {
  let known = declarers.get(defs);
  if (!known || known.generation !== defs.generation) declarers.set(defs, (known = { generation: defs.generation, of: new WeakMap() }));
  let found = known.of.get(definition);
  if (!found) known.of.set(definition, (found = [definition, ...ancestorChain(definition, resolve)].filter((each) => inputTypeOf(each) !== undefined)));
  return found;
}

/** What the contracts are read through. */
export interface InputContractScope {
  readonly defs: DefinitionRegistry;
  readonly contracts: ContractScope;
  readonly shapes: NamedShapeLookup;
}

/** The members of the contract `definition` itself declares. */
function membersOf(definition: ResourceDefinition, { contracts: scope, shapes }: InputContractScope): ContractMembers | undefined {
  const contract = resolveTypeFieldToSchema(inputTypeOf(definition), scope.declarationsFor(definition));
  if (!contract) return undefined;
  interface Part {
    readonly node: unknown;
    readonly document: Schema | undefined;
  }
  interface Frame {
    readonly place: PathId;
    readonly depth: number;
    readonly steps: Generator<Part, boolean, boolean>;
    /** How deep the least deep part stands that was met again at or beneath this one. */
    closes: number;
  }
  const names = new Set<string>();
  const frames: Frame[] = [];
  // A part is open in its document: a shape and one extending it share objects, which say something else in each.
  const places = new SharedPaths<unknown>();
  const open = new OpenNodes<PathId, Frame>();
  const known = new Map<PathId, boolean>();

  /** Whether a part refuses every member it does not name, the names of all it is made of taken. */
  function* refusesOthers(node: Schema, document: Schema | undefined): Generator<Part, boolean, boolean> {
    for (const [name, member] of Object.entries(isSchema(node.properties) ? node.properties : {})) if (member !== false) names.add(name);
    let closed = node.additionalProperties === false && node.patternProperties === undefined;
    if (typeof node.$ref === "string") {
      const target = resolveSchemaReference(node.$ref, document, shapes);
      if (target && (yield target)) closed = true;
    }
    for (const part of Array.isArray(node.allOf) ? node.allOf : []) if (yield { node: part, document }) closed = true;
    for (const key of ["anyOf", "oneOf"] as const) {
      if (!Array.isArray(node[key]) || node[key].length === 0) continue;
      let every = true;
      for (const branch of node[key] as unknown[]) if (!(yield { node: branch, document })) every = false;
      closed ||= every;
    }
    return closed;
  }

  /** The answer for a part where it is known, or its frame opened. */
  const enter = ({ node, document }: Part): boolean => {
    if (!isSchema(node)) return false;
    const place = places.extend(places.extend(ROOT_PATH, node), document);
    const opened = open.enteredWith(place);
    if (opened) {
      const from = frames.at(-1)!;
      from.closes = Math.min(from.closes, opened.depth);
      return false;
    }
    const answered = known.get(place);
    if (answered !== undefined) return answered;
    const frame: Frame = { place, depth: frames.length, steps: refusesOthers(node, document), closes: Infinity };
    open.enter(place, frame);
    frames.push(frame);
    return false;
  };

  let closed = enter({ node: contract, document: contract });
  for (let frame = frames.at(-1); frame; frame = frames.at(-1)) {
    const next = frame.steps.next(closed);
    if (!next.done) {
      closed = enter(next.value);
      continue;
    }
    closed = next.value;
    frames.pop();
    open.leave(frame.place);
    if (frame.closes > frame.depth) known.set(frame.place, closed);
    const from = frames.at(-1);
    if (from) from.closes = Math.min(from.closes, frame.closes);
  }
  return { names, closed };
}

/** The inputs `definition` leaves out of an ancestor's contract, by name: its
 *  nearest contract does, or the `inputs:` it hands the controller it inherits.
 *  Read for what it withholds alone, so nothing records it. */
export function droppedInputsOf(definition: ResourceDefinition, scope: InputContractScope): ReadonlyMap<string, DroppedInput> {
  const { resolveDefinition } = scope.contracts;
  const [nearest, ...above] = declarersOf(definition, scope.defs, resolveDefinition);
  if (!nearest) return NOTHING;
  return recordingReads(undefined, () => {
    const out = new Map<string, DroppedInput>();
    const own = above.length > 0 ? membersOf(nearest, scope) : undefined;
    if (own?.closed) {
      const below = upTo(definition, nearest, resolveDefinition);
      for (const ancestor of above) {
        for (const name of membersOf(ancestor, scope)?.names ?? []) {
          if (!own.names.has(name) && !out.has(name)) out.set(name, { namedBy: ancestor, below });
        }
      }
    }
    // Each `inputs:` on the way to the controller it inherits.
    for (let each: ResourceDefinition | undefined = definition; each && !hasOwnControllerOrTemplate(each); ) {
      const parent: ResourceDefinition | undefined = ancestorChain(each, resolveDefinition)[0];
      const given = parent && givenInputs((each as { inputs?: unknown }).inputs);
      if (given) {
        const [taking] = declarersOf(parent, scope.defs, resolveDefinition);
        for (const name of (taking && membersOf(taking, scope)?.names) ?? []) {
          if (!given.has(name) && !out.has(name)) out.set(name, { namedBy: parent, below: upTo(definition, each, resolveDefinition), omitted: true });
        }
      }
      each = parent;
    }
    return out.size > 0 ? out : NOTHING;
  });
}

function upTo(definition: ResourceDefinition, last: ResourceDefinition, resolve: DefResolver): readonly ResourceDefinition[] {
  const chain = [definition, ...ancestorChain(definition, resolve)];
  return chain.slice(0, chain.indexOf(last) + 1);
}

/** Whether the nearest contract of `definition` names the input `name`. */
export function takesInput(definition: ResourceDefinition, name: string, scope: InputContractScope): boolean {
  const [nearest] = declarersOf(definition, scope.defs, scope.contracts.resolveDefinition);
  return nearest !== undefined && recordingReads(undefined, () => membersOf(nearest, scope)?.names.has(name) === true);
}

/** Why a kind withholds `input`, which it leaves out; `namedBy` the kind naming it, as printed. */
export const droppedInputReason = (name: string, input: DroppedInput, namedBy: string): string =>
  input.omitted ? `its 'inputs:' hands ${namedBy} no '${name}', which it takes.` : `its 'inputType' takes no '${name}', which ${namedBy}'s does.`;

/** Why a template withholds an input it does not hand its `invoke:` entry. */
export const omittedInputReason = (name: string, entry: string, kind: string): string =>
  `its template's 'inputs:' hands the entry '${entry}' no '${name}', which ${kind} takes.`;

/** A root withheld for `reason` wherever a call evaluates. */
export const withheldPerCall = (reason: string): Schema => ({ [CONTEXT_WITHHELD]: reason, [WITHHELD_BY]: "call", [CONTEXT_EVAL]: "runtime" });
