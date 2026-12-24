/**
 * What the repeat check says: why the call is not safe to repeat, what repeats
 * it, what was found where a value could have cleared it, and the fixes in the
 * order they close the hazard — a provider's key first, since only it also
 * covers a call whose answer was lost; a guard, for a re-run, and for a retry
 * over a kind marking codes after which nothing took effect; for such a retry,
 * putting it where only those failures are repeated; then removing the repeat.
 *
 * Every name printed is one the manifest under analysis wrote. Browser-safe.
 */
import type { IdempotentInput } from "./idempotent-input.js";

type Keys = readonly (string | number)[];
type Literal = string | number | boolean;

/** A slot whose contents a re-run from a record runs again as a whole, whatever
 *  the record of the body around it holds. */
export interface Lapse {
  readonly holder: string;
  readonly slot: string;
  readonly attribute: "atomic" | "idempotent" | "replayed";
}

/** Why a record does not hold a value: a template body's `inputs:`, an argument
 *  map a resource writes at a slot, or a slot around it. */
export type Unrecorded = "body" | { readonly node: string; readonly keys: Keys } | Lapse;

/** Why a marked member did not clear a repeat. */
export type RepeatNote =
  | { readonly kind: "null"; readonly member: string }
  | { readonly kind: "computed"; readonly member: string }
  | { readonly kind: "nondeterministic"; readonly member: string; readonly call: string; readonly unrecorded?: Unrecorded }
  | { readonly kind: "unresolved-call"; readonly member: string; readonly call: string; readonly unrecorded?: Unrecorded }
  | { readonly kind: "recomputed-read"; readonly member: string; readonly read: string; readonly unrecorded?: Unrecorded }
  | { readonly kind: "not-literal"; readonly member: string; readonly values: readonly Literal[] }
  | { readonly kind: "not-listed"; readonly member: string; readonly values: readonly Literal[]; readonly value: unknown; readonly baked: boolean }
  | { readonly kind: "untyped"; readonly member: string; readonly elements: boolean }
  | { readonly kind: "unwritten"; readonly member: string }
  /** A guard whose contract marks no member that can be read. */
  | { readonly kind: "unmarked" }
  /** An item of a literal list leaving the member out: the item's place and the
   *  argument map's, both beneath one node. */
  | { readonly kind: "missing-item"; readonly member: string; readonly node?: string; readonly map: Keys; readonly item: Keys };

/** How a region stops repeating what is inside it. */
export type RepeatFix =
  | { readonly kind: "remove-retry"; readonly field: string }
  | {
      readonly kind: "zero-budget";
      readonly field: string;
      readonly budgetAt: readonly string[];
      /** The slot holding the resource that retries, when it is another one. */
      readonly on?: string;
    }
  | { readonly kind: "guard" };

/** Why a retry over a kind marking codes after which nothing took effect does not
 *  repeat after those alone. */
export type RetryBarrier =
  /** It repeats a whole of which the call is one part, and `guarding` where a
   *  guard would hold the call: `by`, a resource of such a kind. */
  | { readonly kind: "composite"; readonly holder: string; readonly guarding?: { readonly by?: string } }
  | { readonly kind: "unkeyed-guard"; readonly holder: string; readonly notes: readonly RepeatNote[] }
  /** The guard's key is recorded in an `atomic` zone opened around the retry. */
  | { readonly kind: "joined-guard"; readonly holder: string }
  | { readonly kind: "changing-key"; readonly member: string }
  /** The loop does not stop there — where `unless` is given, since that field is
   *  written. */
  | { readonly kind: "unhonored"; readonly unless?: string };

/** How a message names what it is about, where it is rendered. */
export interface RepeatWording {
  /** A node's kind as its file spells it. */
  kindOf(node: string): string;
  /** A node's kind and name, or "the inline <Kind>". */
  labelled(node: string): string;
  /** The place at `keys` beneath a resource node, as a run renders it. */
  pathOf(node: string, keys: Keys): string;
}

/** One refusal, as its message reads it. */
export interface RefusedCall {
  readonly callee: string;
  /** The kind's own reason. */
  readonly hazard: string;
  readonly region: { readonly sentence: string; readonly retry: boolean; readonly fix: RepeatFix; readonly repeater?: string };
  /** The codes the kind marks as failures after which nothing took effect. */
  readonly retryable: readonly string[];
  /** Why they do not clear the retry. */
  readonly barrier?: RetryBarrier;
  readonly notes: readonly RepeatNote[];
  /** The guards around the call that ended nothing, each with why. */
  readonly guards: readonly { readonly holder: string; readonly notes: readonly RepeatNote[] }[];
  readonly marks: readonly IdempotentInput[];
  /** True where nothing is passed and nothing can be written beside the entry. */
  readonly bare: boolean;
  /** Where the call is written, when that is not where it is reported: beneath a
   *  node, or — with no place — in the body the node's kind runs, to `entry`. */
  readonly writtenAt?: { readonly node: string; readonly keys?: Keys; readonly entry?: string };
}

/** An author's reason as the middle of a sentence. */
export const clauseOf = (reason: string): string => reason.trim().replace(/\s+/g, " ").replace(/\.$/, "");

export function repeatMessage(call: RefusedCall, wording: RepeatWording): string {
  const { region } = call;
  const kind = wording.kindOf(call.callee);
  const sentences = [
    `${kind} is not safe to repeat: ${clauseOf(call.hazard)}.`,
    `It runs again: ${repeatedClause(call, wording)}.`,
    ...(call.writtenAt ? [`${writtenClause(call.writtenAt, wording)}.`] : []),
    // Two marks of one call may fail alike.
    ...new Set(call.notes.map((note) => `${capitalized(noteClause(note, wording))}.`)),
    ...(region.retry ? [] : call.guards.map((guard) => `${guardClause(guard, wording)}.`)),
    ...barrierClause(call, wording),
    `Fix, in this order: ${fixesOf(call, wording).join("; ")}.`,
  ];
  // A kind marking codes is told what its retry needs; only one marking none is
  // beyond every guard.
  if (region.retry && call.retryable.length === 0) {
    const guard = call.guards[0];
    sentences.push(
      `A guard (${guard ? wording.kindOf(guard.holder) : "a slot that declares `idempotent`"}) does not help: ` +
        `a retry fires only after a failure, and a failed guard body may run again.`,
    );
  }
  return sentences.join(" ");
}

/** What repeats the call: for one part of a retried whole, what comes after it. */
const repeatedClause = ({ region, barrier }: RefusedCall, wording: RepeatWording): string =>
  barrier?.kind === "composite"
    ? `${region.repeater} repeats the whole ${wording.kindOf(barrier.holder)}, and a failure after this call comes when it may already have taken effect`
    : region.sentence;

/** The failures a retry repeats where the kind's marks hold. */
const provenFailure = (codes: readonly string[]): string =>
  `a failure after which nothing took effect (${codes.map((code) => `\`${code}\``).join(", ")})`;

function barrierClause({ barrier, retryable }: RefusedCall, wording: RepeatWording): string[] {
  switch (barrier?.kind) {
    case "unkeyed-guard":
      return [
        `The ${wording.kindOf(barrier.holder)} around it does not hold the retry off: ` +
          `${barrier.notes.map((note) => noteClause(note, wording)).join(", and ")}, so each attempt may claim a fresh key.`,
      ];
    case "joined-guard":
      return [
        `The ${wording.kindOf(barrier.holder)} around it records its key in an \`atomic\` zone opened outside what is retried, where a failed ` +
          "attempt leaves it recorded, so the next attempt would skip the call and report success.",
      ];
    case "unhonored":
      return [
        barrier.unless !== undefined
          ? `\`${barrier.unless}\` is written, so the retry repeats more than ${provenFailure(retryable)}.`
          : "The kind that retries does not declare that it stops after an attempt that may have taken effect (`honorsRetryable`), " +
            `so it repeats more than ${provenFailure(retryable)}.`,
      ];
    default:
      return [];
  }
}

const writtenClause = ({ node, keys, entry }: NonNullable<RefusedCall["writtenAt"]>, wording: RepeatWording): string =>
  keys
    ? `The call is written at '${wording.pathOf(node, keys)}' of ${wording.labelled(node)}`
    : `The call is written in the body of ${wording.kindOf(node)}, to its entry \`${entry}\``;

function guardClause(guard: RefusedCall["guards"][number], wording: RepeatWording): string {
  const why = guard.notes.map((note) => noteClause(note, wording)).join(", and ");
  return (
    `The ${wording.kindOf(guard.holder)} around it does not end the region: ${why}, ` +
    `so each repeat may claim a fresh key and the guard dedupes nothing`
  );
}

function noteClause(note: RepeatNote, wording: RepeatWording): string {
  if (note.kind === "unmarked") return "no member of its input contract is known to hold its key";
  const member = `\`${note.member}\``;
  switch (note.kind) {
    case "null":
      return `${member} may be null, and a call sending none is not deduplicated`;
    case "computed":
      return `${member} is computed as a whole, so whether it holds a stable value cannot be decided`;
    case "nondeterministic":
      return `${member} is not stable: \`${note.call}\` is nondeterministic, so a repeat computes a different value; ${note.unrecorded ? recordClause(note.unrecorded, wording) : "derive it from a stable input (`inputs.<…>`, an id the caller passes)"}`;
    case "unresolved-call":
      return `${member} calls \`${note.call}\`, which resolves to no function, so whether a repeat computes the same value cannot be decided${note.unrecorded ? `; ${recordClause(note.unrecorded, wording)}` : ""}`;
    case "recomputed-read":
      return `${member} reads \`${note.read}\`, which a repeat produces again and may change; ${note.unrecorded ? recordClause(note.unrecorded, wording) : "take it from `inputs.<…>`"}`;
    case "not-literal":
      return `${member} is computed, and only a literal ${listOf(note.values)} clears it`;
    case "not-listed":
      return note.baked
        ? `the resource bakes \`${note.member}: ${String(note.value)}\`, which does not clear it`
        : `\`${note.member}: ${String(note.value)}\` does not clear it`;
    case "untyped":
      return note.elements
        ? `the list is an expression whose elements are not declared to always hold a non-null ${member}`
        : `the value is an expression not declared to always hold a non-null ${member}`;
    case "unwritten":
      return `no ${member} is written`;
    case "missing-item":
      return `${itemPath(note, wording)} writes no ${member}`;
  }
}

/** Why the record of the run around a value does not hold it, and what does. */
function recordClause(why: Unrecorded, wording: RepeatWording): string {
  return `the durable run's record does not cover it, since ${unrecordedClause(why, wording)}; compute it in a step of the durable body and pass it in \`inputs\``;
}

function unrecordedClause(why: Unrecorded, wording: RepeatWording): string {
  if (why === "body") return "the body's `inputs:` are evaluated on every run";
  if ("node" in why) return `the arguments at '${wording.pathOf(why.node, why.keys)}' of ${wording.labelled(why.node)} are evaluated on every run`;
  const slot = `\`${why.slot}\` of ${wording.labelled(why.holder)}`;
  return why.attribute === "replayed" ? `${slot} is a run of its own` : `${slot} declares \`${why.attribute}\`, so a resume runs it again as a whole`;
}

/** An item's place from the argument map it is written in (`messages[1]`). */
function itemPath(note: Extract<RepeatNote, { kind: "missing-item" }>, wording: RepeatWording): string {
  if (note.node === undefined) return pathFrom(note.item.slice(note.map.length));
  const map = wording.pathOf(note.node, note.map);
  const item = wording.pathOf(note.node, note.item);
  return item.startsWith(`${map}.`) ? item.slice(map.length + 1) : item;
}

const pathFrom = (keys: Keys): string =>
  keys.reduce<string>((path, key) => (typeof key === "number" ? `${path}[${key}]` : path === "" ? key : `${path}.${key}`), "");

/** What a retry over a kind marking codes needs to repeat after those alone. */
function barrierFix(barrier: RetryBarrier, codes: readonly string[], wording: RepeatWording): string {
  const only = `only ${provenFailure(codes)} is repeated`;
  switch (barrier.kind) {
    case "composite": {
      const own = `put \`retry\` on the step that calls it, where ${only}, and on each other step that needs one`;
      if (!barrier.guarding) return own;
      const { by } = barrier.guarding;
      return `place the call in a guard with a stable key${by === undefined ? "" : ` (\`${wording.kindOf(by)}\`)`}, or ${own}`;
    }
    case "unkeyed-guard":
      return `key the ${wording.kindOf(barrier.holder)} around it on a stable value, so that ${only}`;
    case "joined-guard":
      return `open that zone inside what is retried, or put \`retry\` on the step that calls it inside the ${wording.kindOf(barrier.holder)}, where ${only}`;
    case "changing-key":
      return `leave \`${barrier.member}\` out, so that ${only}`;
    case "unhonored":
      return barrier.unless !== undefined
        ? `leave \`${barrier.unless}\` out, so that ${only}`
        : `put \`retry\` on the step that calls it instead, where ${only}`;
  }
}

function fixesOf(call: RefusedCall, wording: RepeatWording): string[] {
  const { fix, retry } = call.region;
  const out = [call.bare ? bareFix(call.marks) : valueFix(call.marks)];
  if (!retry) {
    out.push(
      "place the call in a slot that declares `idempotent`, keyed on a stable value — it clears only a repeat after " +
        "the guarded body completed, and a failed body runs again",
      "move the call out of what runs again",
    );
    return out;
  }
  if (call.barrier) out.push(barrierFix(call.barrier, call.retryable, wording));
  const move = call.barrier ? "" : fix.kind === "zero-budget" ? " or move the retry to the step that fails" : " or move it to the step that fails";
  if (fix.kind === "zero-budget") {
    const budget = fix.budgetAt.reduceRight((inner, key) => `{ ${key}: ${inner} }`, "0");
    const where = fix.on === undefined ? "" : ` on the resource, which turns the ${fix.on}'s off for it${move ? "," : ""}`;
    out.push(`set \`${fix.field}: ${budget}\`${where}${move}`);
  } else out.push(`remove the retry${move}`);
  return out;
}

const NO_MARK = "write a stable value at an input that clears it (this kind has none)";

/** What clears a call at one mark. */
function clearingValue({ member, item, mark }: IdempotentInput): string {
  if (item !== undefined) return `a stable \`${item}\` in every item of \`${member}\``;
  if (!mark.values) return `a stable value at \`${member}\``;
  if (mark.values.length === 1) return `\`${member}: ${String(mark.values[0])}\` (where that is true of the call)`;
  return `a literal \`${member}\` (${mark.values.join(", ")})`;
}

const isBakeable = ({ item, mark }: IdempotentInput): boolean => item === undefined && mark.defaultAt !== undefined;

function valueFix(marks: readonly IdempotentInput[]): string {
  if (marks.length === 0) return NO_MARK;
  const ways = marks.map((mark) => `${clearingValue(mark)} in the call's inputs${isBakeable(mark) ? " or baked into the resource" : ""}`);
  return `write ${ways.join(", or ")}`;
}

/** An entry started with nothing takes no `inputs:`: a value is the resource's
 *  own, or passed by a step started in its place. */
function bareFix(marks: readonly IdempotentInput[]): string {
  if (marks.length === 0) return NO_MARK;
  const baked = marks.filter(isBakeable);
  const passed = marks.filter((mark) => !isBakeable(mark));
  return [
    ...(baked.length > 0 ? [`bake ${baked.map(clearingValue).join(", or ")} into the resource`] : []),
    ...(passed.length > 0
      ? [`start a \`Telo.Sequence\` in its place, whose step calls it with ${passed.map(clearingValue).join(", or ")}`]
      : []),
  ].join(", or ");
}

const listOf = (values: readonly Literal[]): string =>
  values.length === 1 ? `\`${String(values[0])}\`` : `one of ${values.map((value) => `\`${String(value)}\``).join(", ")}`;

/** A clause opening a sentence; one opening with a path keeps it as written. */
const capitalized = (text: string): string => (/^(?:the|no) /.test(text) ? text[0]!.toUpperCase() + text.slice(1) : text);
