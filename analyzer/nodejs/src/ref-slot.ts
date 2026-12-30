/**
 * The single reader of the `x-telo-ref` annotation.
 *
 * A reference slot is *recognised* here and nowhere else. Four surfaces ask what
 * a slot accepts — the analyzer's reference checks, the kernel's Phase-5
 * injection, the GUI editor's reference picker, and `ide-support`'s completions
 * / hover / go-to-definition — and before this module each recognised the
 * annotation by pattern-matching its shape (`typeof node["x-telo-ref"] ===
 * "string"`, plus a hand-rolled `anyOf` peel in three of them, and no peel at all
 * in hover). That is why the shape could not change without silently turning
 * every ref slot in the GUI into a free-text field.
 *
 * Browser-safe by construction: no Node built-ins, so the editor and
 * `ide-support` import it directly and the kernel re-imports it rather than
 * carrying a second reader — the split already used for the invocation-contract
 * resolver, the eval-path matcher and the redaction path parser.
 *
 * Two annotation shapes are accepted during the migration:
 *
 *   x-telo-ref: Telo.Operation                  # bare string, no declared use
 *   x-telo-ref:                                 # structured
 *     kind: [Telo.Operation, Telo.Task]
 *     use: call
 *     inputs: /inputs
 *     inputType: { … }                          # optional: the arguments the holder passes itself
 *     restInputs: data                          # optional: the rest arrive per call as data
 *     completedWhen: /prompt                    # optional: a boolean sibling; true, the target obtains what the map leaves out
 *     outputType: { … }                         # optional: what the target must return
 *     outputTo: { slot: /verifier, member: x }  # optional: where the target's output goes (`from:` a pointer into it,
 *                                               # `alsoReadBy:` the sibling field reading the same output)
 *     observes: [version, features]             # optional: need constraints it reports
 *     callsCoReferrers: { kind, slot }          # optional: dispatch calls the target's co-referrers
 *     passes: { shape: 2/shape }                # optional: what the call passes, by input member
 */

/** How control reaches a slot's target, relative to the declaring resource's own
 *  invocation. The one primitive fact every consumer derives its own semantics
 *  from — see `plans/typed-reference-graph.md`. */
export type RefUse =
  /** Names a shape; no runtime instance exists. No edge of any kind. */
  | "schema"
  /** Held and read; control never transfers. Init-order edge only. */
  | "dependency"
  /** Control transfers during my invocation and returns to me. */
  | "call"
  /** Control transfers during my invocation through the kernel's detach
   *  primitive; I do not await it. */
  | "detached"
  /** I register the target; control reaches it after my invocation, driven by a
   *  request or a timer, and the runtime guarantees a fresh ambient context. */
  | "trigger.inbound"
  /** I register the target; control reaches it when someone drains a value I
   *  returned, so no guarantee holds either way. */
  | "trigger.consumer";
import { parseFieldPath } from "@telorun/sdk";
import { enclosingKeys, placeAt, READS_IDENTITY, type ReadPlace, type ReadReporter } from "./read-place.js";

export const REF_USES: readonly RefUse[] = [
  "schema",
  "dependency",
  "call",
  "detached",
  "trigger.inbound",
  "trigger.consumer",
];

export function isRefUse(value: unknown): value is RefUse {
  return typeof value === "string" && (REF_USES as readonly string[]).includes(value);
}

/** True for a use that transfers control to the target at some point. Everything
 *  but `schema` and `dependency`. */
export function transfersControl(use: RefUse): boolean {
  return use !== "schema" && use !== "dependency";
}

/** True for a use by which the declaring resource registers the target for
 *  control arriving later — a request, a timer, a drained value: an entry point. */
export function isTriggerUse(use: string): boolean {
  return use === "trigger.inbound" || use === "trigger.consumer";
}

/** The top-level field a slot pattern or a concrete site starts at
 *  (`routes[].handler` and `routes[1].handler` → `routes`). */
export function topFieldOf(path: string): string {
  const first = parseFieldPath(path)?.[0];
  return typeof first === "string" ? first : "";
}

/** A slot whose use is selected by a sibling config field. The selector must be
 *  statically resolvable — a literal or a schema default — because a call graph
 *  known only at runtime is not statically analyzable. */
export interface RefUseCases {
  /** JSON Pointer relative to the object ENCLOSING the annotated slot: the
   *  resource root for a resource-level slot, the array item for a slot inside
   *  one. No pointer can reach across an array boundary. */
  by: string;
  /** Selector value (stringified as written in YAML) → the uses that hold. */
  cases: Record<string, RefUse[]>;
}

/** A reference slot's declaration, normalized from every accepted shape. */
export interface RefSlot {
  /** Accepted kinds, unioned across a `kind:` list and across `anyOf` branches.
   *  Canonical `<module>.<Kind>` keys on a registered copy (the registry's
   *  registration door derives it); alias-qualified as authored on a written
   *  document, or the legacy `<ns>/<mod>#<Kind>` identity form for an
   *  already-published module. */
  kinds: string[];
  /** The relations the declaring resource has with the target. A set, because a
   *  slot may dispatch its target more than one way within a single invocation
   *  (a cache view calls inline on a miss and detached on a background
   *  revalidation). Empty when the slot declares no use — the bare-string form,
   *  or a slot that defers to {@link RefSlot.useCases}. */
  uses: RefUse[];
  /** Present when the use is chosen by configuration rather than fixed. */
  useCases?: RefUseCases;
  /** JSON Pointer (same anchoring as {@link RefUseCases.by}) naming the field
   *  that carries this call's arguments. Replaces
   *  `x-telo-topology-role: inputs`. */
  inputs?: string;
  /** A JSON Schema of the arguments the declaring resource passes the target
   *  itself, beside the author's {@link RefSlot.inputs} map: a call site is
   *  judged as both together against the target's input contract. Absent: the
   *  holder passes nothing of its own. `validate-ref-slots.ts` reports a
   *  malformed one. */
  inputType?: Record<string, any>;
  /** Where the target inputs neither {@link RefSlot.inputType} nor the
   *  {@link RefSlot.inputs} map supplies come from: `data` — per call, as data
   *  the holder judges itself, so a required one is not refused at the call
   *  site, and every one must be serializable. Absent: they come from nowhere.
   *  `validate-ref-slots.ts` reports any other value. */
  restInputs?: RestInputs;
  /** JSON Pointer (same anchoring as {@link RefUseCases.by}) naming a boolean
   *  sibling: where it holds a literal `true`, the target obtains every input
   *  the {@link RefSlot.inputs} map leaves unbound before it runs, so a
   *  required input missing from the map is not refused at the call site.
   *  `completed-when-slot.ts` reports a misdirected one. */
  completedWhen?: string;
  /** Throws raised by the target — or by anything the target drives — surface
   *  through the DECLARING resource, so its own throws union includes the
   *  target's and its catch scope encloses the target's.
   *
   *  It exists because the relation is real where `use` correctly says nothing:
   *  `Acme.Server.mounts[].mount` is a `dependency` (the server holds the mount
   *  and calls a convention method on it — control reaches a route through the
   *  MOUNT's own `trigger.inbound` slot, not through this one), yet a throw from
   *  that route is exactly what the server renders. Following every `dependency`
   *  edge instead would drag a connection's throws into a router's denominator.
   *
   *  Declared by the kind that HOLDS, because only it knows the throws surface
   *  through it, and it is the same fact its runtime establishes by rethrowing —
   *  so the annotation and the behaviour cannot disagree. */
  throwsThrough?: boolean;
  /** A JSON Schema the target's OUTPUT contract must be assignable to,
   *  covariantly — what the declaring resource reads off whatever the slot
   *  dispatches. A kind constraint says what the target IS; this says what it
   *  RETURNS, which no kind can: `Telo.Executable` admits every sequence, and
   *  only its declared result says whether it yields the shape the holder
   *  consumes. Same vocabulary as a kind-schema node (`x-telo-type`, named
   *  shapes). Absent: the slot asks nothing of the result. */
  outputType?: Record<string, any>;
  /** Where the declaring resource hands this target's output: the member
   *  `member` of the input contract of the target at the sibling slot `slot`
   *  (a JSON Pointer with {@link RefUseCases.by}'s anchoring) — the value at
   *  `from` in the output, the whole output without it. That value, null
   *  removed — null meaning "nothing" — must fit that member. Absent: the
   *  output feeds nothing the analyzer checks. */
  outputTo?: RefOutputTo;
  /** `x-telo-inline: true` on the slot or any `anyOf` branch — accepts an inline
   *  `{kind, ...config}` definition, not only a `!ref`. */
  inline: boolean;
  /** The slot's VALUE branches — `anyOf` / `oneOf` alternatives that carry no
   *  `x-telo-ref`, present only when the reference constraint is itself a
   *  *branch* rather than the node's own annotation.
   *
   *  That narrowing is the whole point. A node-level `x-telo-ref` with branches
   *  beneath it (an Application `targets` entry) uses those branches to describe
   *  the POST-RESOLUTION structural forms a reference takes — a bare string
   *  there is the removed string-reference spelling, and admitting it as a value
   *  would retire `INVALID_REFERENCE_FORM` exactly where it still applies. A
   *  branch-level constraint says something different: this slot holds either a
   *  value of one shape or a reference, and a scalar is then a value, not a
   *  malformed reference. */
  valueBranches: Record<string, any>[];
  /** The constraints of a need the declaring kind observes on the fulfilment it
   *  opens at this slot (`version`, `features`) — reported to the kernel, which
   *  compares them with the outermost need. Absent: the slot observes nothing.
   *  Only recognised tokens are read; `observing-slot.ts` reports the rest. */
  observes?: NeedConstraint[];
  /** Dispatching the declaring resource calls the co-referrers of this slot's
   *  target — see {@link CoReferrerCall}. Absent unless the annotation holds an
   *  object with a string `kind` and `slot`; `co-referrer-slot.ts` reports the
   *  rest. */
  callsCoReferrers?: CoReferrerCall;
  /** Where each input member the declaring resource passes the target comes
   *  from — see {@link PassesLocation}. Members named here count as passed by
   *  the holder. Absent unless the annotation holds an object; each entry is
   *  read as written (a string or an object), `passes-slot.ts` judges it. */
  passes?: Record<string, unknown>;
}

/**
 * `callsCoReferrers: { kind, slot }` — dispatching the declaring resource calls
 * every module-scope declaration of `kind` (or a kind extending it) whose
 * reference slot at `slot` names the same declaration as this slot, in the
 * same module instance (`co-referrers.ts`).
 */
export interface CoReferrerCall {
  /** Alias-qualified as authored; canonical `<module>.<Kind>` on a registered
   *  copy. */
  kind: string;
  /** JSON Pointer to the reference slot of `kind`, from its resource root. */
  slot: string;
}

/** The co-referrer call an annotation value declares, when it is readable. */
function readCoReferrerCall(raw: unknown): CoReferrerCall | undefined {
  if (!isSchemaObject(raw)) return undefined;
  const { kind, slot } = raw as { kind?: unknown; slot?: unknown };
  return typeof kind === "string" && typeof slot === "string" ? { kind, slot } : undefined;
}

/** See {@link RefSlot.restInputs}. A closed set of sources. */
export type RestInputs = "data";

export const REST_INPUTS: readonly RestInputs[] = ["data"];

export function isRestInputs(value: unknown): value is RestInputs {
  return value === "data";
}

/** See {@link RefSlot.outputTo}. */
export interface RefOutputTo {
  readonly slot: string;
  readonly member: string;
  /** A JSON Pointer into the target's output naming the value handed over;
   *  absent for the whole output (`""` is read as absent). */
  readonly from?: string;
  /** A JSON Pointer, anchored as {@link RefOutputTo.slot} is, to the sibling
   *  field that reads the same output: where it holds a value, a target that
   *  does not declare {@link RefOutputTo.member} is accepted. */
  readonly alsoReadBy?: string;
}

/** True for a JSON Pointer (RFC 6901), `""` included. */
export function isJsonPointer(value: unknown): value is string {
  return typeof value === "string" && /^(\/([^/~]|~[01])*)*$/.test(value);
}

/** True for a JSON Pointer to a sibling: one non-empty segment or more. */
export function isSiblingPointer(value: unknown): value is string {
  return typeof value === "string" && /^(\/([^/~]|~[01])+)+$/.test(value);
}

/** The `outputTo` an annotation declares, or undefined for anything else —
 *  which `output-to-slot.ts` reports. */
export function readOutputTo(value: unknown): RefOutputTo | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { slot, member, from, alsoReadBy } = value as Record<string, unknown>;
  if (!isSiblingPointer(slot)) return undefined;
  if (typeof member !== "string" || member.length === 0) return undefined;
  if (from !== undefined && !isJsonPointer(from)) return undefined;
  if (alsoReadBy !== undefined && !isSiblingPointer(alsoReadBy)) return undefined;
  return { slot, member, ...(from ? { from } : {}), ...(alsoReadBy !== undefined ? { alsoReadBy } : {}) };
}

/** A constraint a need may state and a reference slot may observe. */
export type NeedConstraint = "version" | "features";

export const NEED_CONSTRAINTS: readonly NeedConstraint[] = ["version", "features"];

export function isNeedConstraint(value: unknown): value is NeedConstraint {
  return value === "version" || value === "features";
}

/** Every use a slot can take, flattening a case map. The conservative reading
 *  for a consumer that does not resolve the selector. */
export function possibleUses(slot: RefSlot): RefUse[] {
  if (!slot.useCases) return slot.uses;
  const out = new Set<RefUse>(slot.uses);
  for (const uses of Object.values(slot.useCases.cases)) {
    for (const use of uses) out.add(use);
  }
  return [...out];
}

/** True when every use the slot can take, across every case of a case map, is
 *  `schema`: the slot names a declaration to be read, never an instance. */
export function isSchemaOnlySlot(slot: RefSlot): boolean {
  const uses = possibleUses(slot);
  return uses.length > 0 && uses.every((use) => use === "schema");
}

/** True when every use the slot can take, across every case of a case map,
 *  transfers control: the holder dispatches the target and reads nothing of it. */
export function isDispatchOnlySlot(slot: RefSlot): boolean {
  const uses = possibleUses(slot);
  return uses.length > 0 && uses.every(transfersControl);
}

/** The uses a slot reads what it holds through, never dispatching to it. */
const READING_USES: ReadonlySet<RefUse> = new Set<RefUse>(["dependency", "schema"]);

/** True when `slots`, every slot declared at one place, state their uses and
 *  each, across every case of a case map, only reads what stands there: where a
 *  stored document may declare inline. */
export function onlyReadsTarget(slots: readonly RefSlot[]): boolean {
  const uses = slots.flatMap(possibleUses);
  return uses.length > 0 && uses.every((use) => READING_USES.has(use));
}

/** True when the slot states what the declaring resource does with the target.
 *  False only for the legacy bare-string form. */
export function hasDeclaredUse(slot: RefSlot): boolean {
  return slot.uses.length > 0 || slot.useCases !== undefined;
}

function normalizeUses(raw: unknown): RefUse[] {
  if (isRefUse(raw)) return [raw];
  if (Array.isArray(raw)) return raw.filter(isRefUse);
  return [];
}

function readUseCases(raw: unknown): RefUseCases | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.by !== "string") return undefined;
  const rawCases = obj.cases;
  if (!rawCases || typeof rawCases !== "object" || Array.isArray(rawCases)) return undefined;
  const cases: Record<string, RefUse[]> = {};
  for (const [key, value] of Object.entries(rawCases as Record<string, unknown>)) {
    cases[key] = normalizeUses(value);
  }
  return { by: obj.by, cases };
}

/** Kind names declared by one annotation value, in either shape. */
function readKinds(annotation: unknown): string[] {
  if (typeof annotation === "string") return annotation ? [annotation] : [];
  if (!annotation || typeof annotation !== "object" || Array.isArray(annotation)) return [];
  const kind = (annotation as Record<string, unknown>).kind;
  if (typeof kind === "string") return kind ? [kind] : [];
  if (Array.isArray(kind)) return kind.filter((k): k is string => typeof k === "string" && !!k);
  return [];
}

/** The nodes carrying an `x-telo-ref` for this slot: the node itself plus any
 *  `anyOf` / `oneOf` branch. The multi-kind shape the `kind:` list replaces.
 *
 *  `oneOf` is peeled because the editor's picker always did and the analyzer
 *  never did — unifying on the wider reading is the point of a single accessor.
 *  The no-op claim is scoped to THIS repo: no schema here puts an `x-telo-ref`
 *  under `oneOf`, so for the standard library this cannot add a field-map entry
 *  (and hence a Phase-5 injection site) that did not exist before. An
 *  already-published third-party module that does use that spelling gains an
 *  injection site on upgrade — behavior its author most plausibly intended (the
 *  editor already treated the slot as a reference), but a change of behavior
 *  nonetheless, and part of this release's contract. */
function annotationNodes(node: Record<string, any> | undefined): Record<string, any>[] {
  if (!node || typeof node !== "object") return [];
  const out: Record<string, any>[] = [];
  if (node["x-telo-ref"] !== undefined) out.push(node);
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = node[key];
    if (!Array.isArray(branches)) continue;
    for (const branch of branches) {
      if (branch && typeof branch === "object" && branch["x-telo-ref"] !== undefined) {
        out.push(branch);
      }
    }
  }
  return out;
}

/** The branches of a value-or-reference union — see {@link RefSlot.valueBranches}.
 *  Empty unless the node delegates its reference constraint to a branch. */
function valueBranchesOf(node: Record<string, any> | undefined): Record<string, any>[] {
  if (!node || typeof node !== "object") return [];
  if (node["x-telo-ref"] !== undefined) return [];
  const out: Record<string, any>[] = [];
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = node[key];
    if (!Array.isArray(branches)) continue;
    const carriesRef = branches.some(
      (b) => b && typeof b === "object" && b["x-telo-ref"] !== undefined,
    );
    if (!carriesRef) continue;
    for (const branch of branches) {
      if (!branch || typeof branch !== "object") continue;
      if (branch["x-telo-ref"] !== undefined) continue;
      out.push(branch as Record<string, any>);
    }
  }
  return out;
}

/**
 * Reads a schema node as a reference slot, or `undefined` when it declares none.
 *
 * Unions the accepted kinds across the `kind:` list and across `anyOf` branches,
 * which is the model the analyzer has always had internally — `RefFieldEntry`
 * has carried a flat `refs: string[]` since before the structured form existed.
 * A `use` declared on more than one branch is taken once; a *disagreement*
 * between branches is left visible in the returned set rather than silently
 * resolved here, so `validate-ref-slots.ts` reports it against the authored
 * node (`X_TELO_REF_USE_CONFLICT`) — the same split that keeps this reader
 * lenient about unrecognized `use` tokens while that pass rejects them.
 */
export function readRefSlot(node: Record<string, any> | undefined): RefSlot | undefined {
  const nodes = annotationNodes(node);
  if (nodes.length === 0) return undefined;

  const kinds: string[] = [];
  const uses = new Set<RefUse>();
  let useCases: RefUseCases | undefined;
  let inputs: string | undefined;
  let inputType: Record<string, any> | undefined;
  let restInputs: RestInputs | undefined;
  let completedWhen: string | undefined;
  let throwsThrough = false;
  let outputType: Record<string, any> | undefined;
  let outputTo: RefOutputTo | undefined;
  const observes = new Set<NeedConstraint>();
  let callsCoReferrers: CoReferrerCall | undefined;
  let passes: Record<string, unknown> | undefined;

  for (const carrier of nodes) {
    const annotation = carrier["x-telo-ref"];
    for (const kind of readKinds(annotation)) {
      if (!kinds.includes(kind)) kinds.push(kind);
    }
    if (!annotation || typeof annotation !== "object" || Array.isArray(annotation)) continue;
    const obj = annotation as Record<string, unknown>;
    for (const use of normalizeUses(obj.use)) uses.add(use);
    useCases ??= readUseCases(obj.use);
    if (typeof obj.inputs === "string") inputs ??= obj.inputs;
    if (isHolderInputType(obj.inputType)) inputType ??= obj.inputType;
    if (isRestInputs(obj.restInputs)) restInputs ??= obj.restInputs;
    if (typeof obj.completedWhen === "string") completedWhen ??= obj.completedWhen;
    if (obj.throwsThrough === true) throwsThrough = true;
    if (isSchemaObject(obj.outputType)) outputType ??= obj.outputType;
    outputTo ??= readOutputTo(obj.outputTo);
    if (Array.isArray(obj.observes)) {
      for (const token of obj.observes) if (isNeedConstraint(token)) observes.add(token);
    }
    callsCoReferrers ??= readCoReferrerCall(obj.callsCoReferrers);
    if (isSchemaObject(obj.passes)) passes ??= obj.passes;
  }

  const slot: RefSlot = {
    kinds,
    uses: [...uses],
    inline: node?.["x-telo-inline"] === true || nodes.some((n) => n["x-telo-inline"] === true),
    valueBranches: valueBranchesOf(node),
  };
  if (useCases) slot.useCases = useCases;
  if (inputs !== undefined) slot.inputs = inputs;
  if (inputType) slot.inputType = inputType;
  if (restInputs) slot.restInputs = restInputs;
  if (completedWhen !== undefined) slot.completedWhen = completedWhen;
  if (throwsThrough) slot.throwsThrough = true;
  if (outputType) slot.outputType = outputType;
  if (outputTo) slot.outputTo = outputTo;
  if (observes.size > 0) slot.observes = NEED_CONSTRAINTS.filter((c) => observes.has(c));
  if (callsCoReferrers) slot.callsCoReferrers = callsCoReferrers;
  if (passes) slot.passes = passes;
  return slot;
}

function isSchemaObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** An `inputType` the reader takes: a schema object naming the members the
 *  holder passes under `properties`. */
export function isHolderInputType(value: unknown): value is Record<string, any> {
  return isSchemaObject(value) && isSchemaObject(value.properties);
}

/** The members a slot's holder passes itself, by name: those its `inputType`
 *  names, then those its `passes` names. */
export function holderInputNames(slot: { readonly inputType?: Record<string, any>; readonly passes?: Record<string, unknown> }): string[] {
  const names = slot.inputType ? Object.keys(slot.inputType.properties as Record<string, unknown>) : [];
  for (const member of Object.keys(slot.passes ?? {})) if (!names.includes(member)) names.push(member);
  return names;
}

/** True when the node declares a reference slot in any accepted shape. The
 *  recognition test every surface used to spell for itself. */
export function isRefSlot(node: Record<string, any> | undefined): boolean {
  return annotationNodes(node).length > 0;
}

/**
 * Re-emits a slot as a canonical structured annotation value.
 *
 * For a consumer that has to *synthesize* a schema node and keep its reference
 * slot intact — `ide-support` merges `anyOf` branches into one node for
 * completion, and the merged node would otherwise carry no constraint at all,
 * because the branches that held it are gone.
 */
export function refSlotAnnotation(slot: RefSlot): Record<string, unknown> {
  const annotation: Record<string, unknown> = {
    kind: slot.kinds.length === 1 ? slot.kinds[0] : slot.kinds,
  };
  if (slot.useCases) annotation.use = slot.useCases;
  else if (slot.uses.length === 1) annotation.use = slot.uses[0];
  else if (slot.uses.length > 1) annotation.use = slot.uses;
  if (slot.inputs !== undefined) annotation.inputs = slot.inputs;
  if (slot.inputType) annotation.inputType = slot.inputType;
  if (slot.restInputs) annotation.restInputs = slot.restInputs;
  if (slot.completedWhen !== undefined) annotation.completedWhen = slot.completedWhen;
  if (slot.throwsThrough) annotation.throwsThrough = true;
  if (slot.outputType) annotation.outputType = slot.outputType;
  if (slot.outputTo) annotation.outputTo = { ...slot.outputTo };
  if (slot.observes) annotation.observes = [...slot.observes];
  if (slot.callsCoReferrers) annotation.callsCoReferrers = { ...slot.callsCoReferrers };
  if (slot.passes) annotation.passes = { ...slot.passes };
  return annotation;
}

/**
 * `annotationHolder` with every kind name its `x-telo-ref` declares mapped
 * through `map`, in whichever shape it is written — a copy holding the mapped
 * names, or the holder itself when `map` changes none. `map` returns the
 * replacement, or `undefined` to keep the name as written (an unresolvable
 * constraint, quoted as its author wrote it). The holder is never written to.
 *
 * Lives here rather than in the caller so that adding an annotation shape is a
 * one-file change on the derivation side as well as the read side.
 */
export function withRefSlotKinds<T extends Record<string, any>>(
  annotationHolder: T,
  map: (kind: string) => string | undefined,
): T {
  const annotation = annotationHolder["x-telo-ref"];
  if (typeof annotation === "string") {
    const next = map(annotation);
    return next === undefined || next === annotation ? annotationHolder : { ...annotationHolder, "x-telo-ref": next };
  }
  if (!isSchemaObject(annotation)) return annotationHolder;
  let kind: unknown = annotation.kind;
  if (typeof kind === "string") {
    kind = map(kind) ?? kind;
  } else if (Array.isArray(kind)) {
    const kinds = kind.map((k) => (typeof k === "string" ? (map(k) ?? k) : k));
    if (kinds.some((k, i) => k !== (annotation.kind as unknown[])[i])) kind = kinds;
  }
  return kind === annotation.kind ? annotationHolder : { ...annotationHolder, "x-telo-ref": { ...annotation, kind } };
}

/**
 * `node` with the kind its own `x-telo-ref`'s `callsCoReferrers` names mapped
 * through `map` — a copy, or the node itself when nothing maps. A union's
 * branches carry annotations of their own, each mapped where a walk meets it.
 * `map` returns `undefined` to keep the name as written, which
 * `co-referrer-slot.ts` then reports.
 */
export function withCoReferrerKinds<T extends Record<string, any>>(
  node: T,
  map: (kind: string) => string | undefined,
): T {
  const annotation = node["x-telo-ref"];
  const call = isSchemaObject(annotation) ? annotation.callsCoReferrers : undefined;
  if (!isSchemaObject(call) || typeof call.kind !== "string") return node;
  const kind = map(call.kind);
  if (kind === undefined || kind === call.kind) return node;
  return { ...node, "x-telo-ref": { ...annotation, callsCoReferrers: { ...call, kind } } };
}

/** What `x-telo-ref` reads: the reference at the slot, its target held as its
 *  identity, the call's argument map its `inputs` pointer names, the sibling
 *  `completedWhen` names, the sibling a case map's `by` selects on, the
 *  sibling slot `outputTo` feeds and the sibling its `alsoReadBy` names, all
 *  from the enclosing object. */
export const refSlotReads: ReadReporter = ({ value, at }) => {
  const out: ReadPlace[] = [{ kind: "reference", keys: at, transitive: false, reads: READS_IDENTITY }];
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const { inputs, use, completedWhen } = value as { inputs?: unknown; use?: unknown; completedWhen?: unknown };
    if (typeof inputs === "string") out.push({ kind: "value", keys: placeAt(enclosingKeys(at), inputs) });
    if (typeof completedWhen === "string") out.push({ kind: "value", keys: placeAt(enclosingKeys(at), completedWhen) });
    const by = (use as { by?: unknown } | undefined)?.by;
    if (typeof by === "string") out.push({ kind: "value", keys: placeAt(enclosingKeys(at), by) });
    const outputTo = readOutputTo((value as { outputTo?: unknown }).outputTo);
    if (outputTo) {
      out.push({ kind: "reference", keys: placeAt(enclosingKeys(at), outputTo.slot), transitive: false, reads: READS_IDENTITY });
      if (outputTo.alsoReadBy !== undefined) out.push({ kind: "value", keys: placeAt(enclosingKeys(at), outputTo.alsoReadBy) });
    }
  }
  return out;
};
