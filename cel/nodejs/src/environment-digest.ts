/**
 * The digest of an environment — one of the four things an emitted module's cache key is
 * over.
 *
 * It is taken over the environment's **resolved listing**, never over its registration
 * history: a function registered and then replaced leaves one entry, and two environments
 * built by different orders of the same registrations are the same environment. Keying on
 * the history instead would fragment the cache into one entry per way of arriving at the
 * same answers, which is the same defect as a key that is too narrow wearing the other
 * face.
 *
 * So every line below is a fact about what the environment *is*: every function signature
 * surviving registration and removal, every named type with its base, parameters, fields and
 * construction, every variable with its name and its type's whole structure (a record's
 * fields, undeclared and absent members, each field's finite set, a tuple's positions and rest), every namespace with the functions it
 * declares and the structure of each result it declares as a schema, and every option value. The lines are sorted, so the order they were produced in cannot
 * reach the digest.
 *
 * **What the digest is for, in this engine.** Overloads are resolved at evaluation on the
 * values' own types (`backend-runtime.ts`), so a replaced library does not change the
 * emitted *text* the way it would in an engine that baked a resolution into the output.
 * What it changes is the runtime object the module is handed — and the module's integrity
 * header repeats this digest, so a module can only ever be run against the environment it
 * was written for. The wide key is therefore what makes the header a proof rather than a
 * hope, and over-keying is the safe direction: a key too wide costs a recompile, a key too
 * narrow runs the wrong code.
 *
 * **One limit, written down rather than hidden:** an option written explicitly as its own
 * default is a different line from one left out, so a host that passes
 * `standardLibrary: true` and a host that relies on the default are two cache entries for
 * one environment. Normalizing that would mean teaching this file every option's default —
 * a second copy of what the constructor already decides, and the kind of copy that drifts.
 * The cost is one extra emission; the cost of the copy going stale is a wrong key.
 *
 * **A second limit:** a type is written once per object and referred back to (`@<n>`) after that,
 * so two equal types, one holding a part as one object and the other as two, are two texts, and so
 * are two equal records holding their pattern parts in another order. The cost is again one extra
 * emission. The other direction cannot happen: types are numbered in an order the written form
 * fixes (a tuple's rest ahead of its positions, always), so `@<n>` stands for one exact object the
 * text already says.
 *
 * **Depth and cost.** A type or an option value of any depth is written from a list on the
 * heap, each piece appended once and joined once.
 */

import type { CelType, FieldEnumValue, PatternPart } from "./cel-type.js";
import type { CelEnvironmentOptions, Definitions } from "./environment.js";
import { sha256OfText } from "./sha256.js";
import { countTypeVisit } from "./type-visits.js";

/** What the digest reads of an environment — its listing and its options, nothing else. */
export interface DigestedEnvironment {
  definitions(): Definitions;
  readonly options: CelEnvironmentOptions;
}

/** One container of a value being written, and how far into it the writing is. */
interface JsonFrame {
  readonly container: object;
  /** An object's keys in order; absent for an array. */
  readonly keys?: readonly string[];
  at: number;
}

/** JSON with every object's keys in order, so two equal values are one text. */
function canonicalJson(root: unknown): string {
  const pieces: string[] = [];
  const frames: JsonFrame[] = [];
  const open = new Set<object>();
  const write = (value: unknown): void => {
    if (value === null || typeof value !== "object") {
      pieces.push(JSON.stringify(value) ?? "null");
      return;
    }
    // A value holding itself has no text, and the list would otherwise grow without end.
    if (open.has(value)) throw new RangeError("canonicalJson: the value holds itself");
    open.add(value);
    const keys = Array.isArray(value) ? undefined : Object.keys(value).sort(compareText);
    pieces.push(keys ? "{" : "[");
    frames.push({ container: value, keys, at: 0 });
  };
  write(root);
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    const { container, keys, at } = frame;
    if (at === (keys ?? (container as readonly unknown[])).length) {
      pieces.push(keys ? "}" : "]");
      open.delete(container);
      frames.pop();
      continue;
    }
    frame.at += 1;
    if (at > 0) pieces.push(",");
    if (keys) {
      const key = keys[at]!;
      pieces.push(`${JSON.stringify(key)}:`);
      write((container as Record<string, unknown>)[key]);
    } else if (at in container) {
      // An array's hole is written as nothing between its separators.
      write((container as readonly unknown[])[at]);
    }
  }
  return pieces.join("");
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * How one option contributes. A **function**-valued option (the schema resolver) is
 * recorded as present rather than inspected: its answers are already in the variable types
 * the listing carries, which is the resolved form of exactly what it decided. An option
 * nothing supplied and one supplied as `undefined` are one environment, so both read
 * `absent`.
 */
function optionText(value: unknown): string {
  if (value === undefined) return "absent";
  if (typeof value === "function") return "present";
  return canonicalJson(value);
}

/** Every line of the environment's resolved listing, canonically sorted. */
export function environmentListing(environment: DigestedEnvironment): readonly string[] {
  const definitions = environment.definitions();
  const lines: string[] = [];
  for (const key of Object.keys(environment.options)) {
    lines.push(`option ${key} ${optionText((environment.options as Record<string, unknown>)[key])}`);
  }
  for (const variable of definitions.variables) {
    lines.push(`variable ${variable.name} ${typeStructure(variable.type)} ${variable.constant}`);
  }
  for (const held of definitions.functions) {
    lines.push(
      [
        "function",
        held.signature,
        held.receiverType ?? "-",
        held.deterministic,
        held.hostBacked,
        canonicalJson(held.throws ?? null),
        held.origin ?? "-",
      ].join(" "),
    );
  }
  for (const held of definitions.types) {
    // A field decides whether a read of it checks clean, and whether a type is constructible,
    // what it requires and who builds it decide what a construction answers, so two
    // environments differing only in one of them must not share an emitted module.
    lines.push(
      `type ${held.name} ${held.base} ${canonicalJson(held.parameters)} ${canonicalJson(held.fields ?? null)} ${canonicalJson(held.constructible ?? null)}`,
    );
  }
  for (const held of definitions.namespaces) {
    // Openness is part of the surface, not a convenience: it decides whether an undeclared
    // name checks clean, so two environments differing only in it answer differently and must
    // not share an emitted module.
    const declarations = held.functions.map((listed) => listed.declaration);
    lines.push(`namespace ${held.name} ${held.open ? "open" : "closed"} ${canonicalJson(declarations.sort(compareText))}`);
    // A result declared as a schema prints cut, so its listed text does not identify it:
    // its structure does.
    for (const listed of held.functions) {
      if (listed.resultType === undefined) continue;
      lines.push(`namespace-result ${held.name} ${JSON.stringify(listed.declaration)} ${typeStructure(listed.resultType)}`);
    }
  }
  return lines.sort(compareText);
}

/** Text in order, a list within it standing where its pieces belong. */
type Pieces = (string | Pieces)[];

/**
 * What the writer has still to do, in the order types are numbered: write a type, append a
 * piece, turn to another list, or place one in this.
 */
type Step = string | CelType | { readonly into: Pieces } | { readonly place: Pieces };

function joined(pieces: Pieces): string {
  const flat: string[] = [];
  const pending: (string | Pieces)[] = [pieces];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (typeof next === "string") flat.push(next);
    else for (let at = next.length - 1; at >= 0; at -= 1) pending.push(next[at]!);
  }
  return flat.join("");
}

/** `write` for each item, a comma before each one but the first of its container. */
function separated<T>(steps: Step[], items: readonly T[], first: boolean, write: (item: T) => void): boolean {
  for (const item of items) {
    if (!first) steps.push(",");
    first = false;
    write(item);
  }
  return first;
}

/** One record's `patternProperties` part: its entries in pattern order, then its additional. */
function patternSteps(steps: Step[], part: PatternPart): void {
  steps.push("[");
  const entries = [...part.fields].sort((left, right) => compareText(left.pattern, right.pattern));
  const empty = separated(steps, entries, true, (entry) => {
    steps.push(`/${JSON.stringify(entry.pattern)}:`, entry.type ?? "-");
  });
  if (part.additionalFields !== undefined) steps.push(empty ? "..." : ",...", part.additionalFields);
  steps.push("]");
}

/** What writing one type is made of, `into` being the list its text goes to. */
function typeSteps(type: CelType, into: Pieces): Step[] {
  switch (type.kind) {
    case "dyn":
      return ["dyn"];
    case "primitive":
      return [type.name];
    case "parameter":
      return [`'${type.name}`];
    case "list": {
      const steps: Step[] = ["list<", type.element];
      if (!type.prefixElements) {
        steps.push(">");
        return steps;
      }
      // The rest is numbered before the positions written ahead of it.
      const rest: Pieces = [];
      if (type.additionalElements !== undefined) {
        steps.push({ into: rest }, " ...", type.additionalElements, { into });
      }
      steps.push(" [");
      separated(steps, type.prefixElements, true, (position) => steps.push(position));
      steps.push("]", { place: rest }, ">");
      return steps;
    }
    case "map":
      return ["map<", type.key, ",", type.value, ">"];
    case "optional":
      return ["optional<", type.value, ">"];
    case "union": {
      const steps: Step[] = ["("];
      type.members.forEach((member, at) => steps.push(...(at > 0 ? ["|", member] : [member])));
      steps.push(")");
      return steps;
    }
    case "nominal": {
      const steps: Step[] = [`${JSON.stringify(type.name)}<`];
      separated(steps, type.args, true, (arg) => steps.push(arg));
      steps.push(">");
      return steps;
    }
    case "record": {
      const steps: Step[] = [`${type.name === undefined ? "" : JSON.stringify(type.name)}{`];
      let first = separated(steps, [...type.fields.keys()].sort(compareText), true, (name) => {
        steps.push(`${JSON.stringify(name)}:`, type.fields.get(name)!);
      });
      first = separated(steps, [...(type.absentFields ?? [])].sort(compareText), first, (name) => {
        steps.push(`-${JSON.stringify(name)}`);
      });
      const enums = [...(type.fieldEnums ?? [])].sort(([left], [right]) => compareText(left, right));
      first = separated(steps, enums, first, ([name, values]) => {
        steps.push(`=${JSON.stringify(name)}:[${values.map(enumValueText).join(",")}]`);
      });
      // In the order the record holds them, which is the order their types are numbered in.
      first = separated(steps, type.patternParts ?? [], first, (part) => patternSteps(steps, part));
      if (type.additionalFields !== undefined) steps.push(first ? "..." : ",...", type.additionalFields);
      steps.push("}");
      return steps;
    }
  }
}

/**
 * A type written whole, where its printed name is not: a record's fields in name order with
 * its absent members, its pattern parts as held with each part's entries in pattern order, and
 * its undeclared members, a tuple's
 * positions and rest. A type object met again
 * is written as `@<n>`, its order of first appearance, so a shape shared a hundred times is
 * written once.
 */
function typeStructure(root: CelType): string {
  const seen = new Map<CelType, number>();
  const text: Pieces = [];
  let into = text;
  const pending: Step[] = [root];
  while (pending.length > 0) {
    const step = pending.pop()!;
    if (typeof step === "string") into.push(step);
    else if ("into" in step) into = step.into;
    else if ("place" in step) into.push(step.place);
    else {
      countTypeVisit();
      const held = seen.get(step);
      if (held !== undefined) {
        into.push(`@${held}`);
        continue;
      }
      if (step.kind !== "dyn" && step.kind !== "primitive" && step.kind !== "parameter") seen.set(step, seen.size);
      const steps = typeSteps(step, into);
      for (let at = steps.length - 1; at >= 0; at -= 1) pending.push(steps[at]!);
    }
  }
  return joined(text);
}

/** A value of a field's set, its type written beside it: a set is already in canonical order. */
function enumValueText(value: FieldEnumValue): string {
  if (typeof value === "bigint") return `i${value}`;
  if (typeof value === "number") return `d${value}`;
  return JSON.stringify(value);
}

/** The digest of an environment: 64 hexadecimal characters over its sorted listing. */
export function environmentDigest(environment: DigestedEnvironment): string {
  return sha256OfText(environmentListing(environment).join("\n"));
}
