/**
 * Static validation of the `x-telo-ref` annotation itself — the strict half of
 * the accessor split. `readRefSlot` is deliberately lenient (it normalizes
 * whatever it can read, because every surface must keep working mid-migration);
 * this pass reads the RAW annotation and reports what leniency would otherwise
 * silently absorb:
 *
 *  - an unrecognized `use` token — a typo like `use: cal` would degrade to the
 *    legacy no-use reading, indistinguishable from a slot that never answered;
 *  - a structured annotation with no `kind` — the editor would recognise the
 *    slot but have nothing to pick against;
 *  - a structured annotation with no `use` — the structured form is the
 *    declaration that answers the question; omitting it is only legal in the
 *    legacy bare-string spelling;
 *  - `anyOf` branches whose declared uses disagree — a state with no meaning,
 *    since `use` is a property of the slot, never of a branch;
 *  - a `use` case map whose selector is written in CEL — a call graph known
 *    only at runtime is not statically analyzable, which is the property the
 *    typed reference graph exists to protect. There is deliberately no
 *    fallback: no single value is conservative for every consumer;
 *  - a `completedWhen` naming no boolean sibling, or on a slot pairing no
 *    `inputs:` map (`completed-when-slot.ts`);
 *  - an argument map paired by an `inputs:` pointer (or a step item's
 *    `x-telo-topology-role: inputs`) that may be omitted and declares no literal
 *    object `default:` — what an omitted map is dispatched and judged as.
 *
 * Scoping follows `X_TELO_REF_UNRESOLVED`: schema issues are reported only for
 * definitions in the entry's own modules, and the dynamic-selector issue only
 * for manifests in them — a published dependency's slot is not the consumer's
 * to fix.
 *
 * Browser-safe: no Node built-ins.
 */
import { appendConcreteKey } from "@telorun/sdk";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { buildCallGraph, selectorKeysOf, type CallGraph } from "./call-graph.js";
import { parseKeys, pathText } from "./template-expansion.js";
import { CALLABLE_ROLE, isCallableKind, resolveSignature } from "./callable-signature.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import type { DefResolver } from "./extends-resolution.js";
import { isHolderInputType, isRefUse, isRestInputs, readRefSlot, REF_USES, REST_INPUTS, type RefUse } from "./ref-slot.js";
import { argumentMapDefaultProblems } from "./argument-map-default.js";
import { entryPointOf } from "./role-roster.js";
import { PASSES_CODE } from "./passes-slot.js";
import { OUTPUT_TO_CODE } from "./output-to-slot.js";

export interface RefSlotIssue {
  code:
    | "X_TELO_REF_INVALID_USE"
    | "X_TELO_REF_MISSING_USE"
    | "X_TELO_REF_MISSING_KIND"
    | "X_TELO_REF_USE_CONFLICT"
    | "X_TELO_REF_DYNAMIC_SELECTOR"
    | "X_TELO_REF_UNKNOWN_KEY"
    | "X_TELO_REF_INVALID_THROWS_THROUGH"
    | "X_TELO_REF_INVALID_OUTPUT_TYPE"
    | "X_TELO_REF_INVALID_INPUT_TYPE"
    | typeof REST_INPUTS_CODE
    | "X_TELO_REF_INVALID_OBSERVES"
    | "X_TELO_REF_INVALID_COMPLETED_WHEN"
    | "ARGUMENT_MAP_DEFAULT_INVALID";
  /** The definition (schema issues) or resource (selector issues) at fault. */
  manifest: ResourceManifest;
  /** Schema path of the slot (schema issues) or concrete value path of the
   *  selector's site (dynamic-selector issues). */
  path: string;
  message: string;
}

const VALID_USES = REF_USES.join(", ");

/** Raw `use` tokens carried by one annotation value: scalar, list, and every
 *  case of a case map. Returned unfiltered so a typo is visible. */
function rawUseTokens(use: unknown): unknown[] {
  if (use === undefined) return [];
  if (Array.isArray(use)) return use;
  if (use && typeof use === "object") {
    const cases = (use as Record<string, unknown>).cases;
    if (!cases || typeof cases !== "object") return [];
    return Object.values(cases as Record<string, unknown>).flatMap((v) =>
      Array.isArray(v) ? v : [v],
    );
  }
  return [use];
}

/** The declared fixed uses of one annotation (scalar/list form only), for the
 *  branch-disagreement check. */
function declaredUses(use: unknown): RefUse[] {
  if (isRefUse(use)) return [use];
  if (Array.isArray(use)) return use.filter(isRefUse);
  return [];
}

function checkAnnotation(
  annotation: unknown,
  manifest: ResourceManifest,
  path: string,
  issues: RefSlotIssue[],
): RefUse[] | undefined {
  if (typeof annotation === "string" || annotation === undefined) return undefined;
  if (!annotation || typeof annotation !== "object" || Array.isArray(annotation)) return undefined;
  const obj = annotation as Record<string, unknown>;

  const kind = obj.kind;
  const hasKind =
    (typeof kind === "string" && kind.length > 0) ||
    (Array.isArray(kind) && kind.some((k) => typeof k === "string" && k.length > 0));
  if (!hasKind) {
    issues.push({
      code: "X_TELO_REF_MISSING_KIND",
      manifest,
      path,
      message:
        `x-telo-ref at '${path}' declares no 'kind'. The structured form is ` +
        `'{ kind: <Alias>.<Kind> | [<kinds>], use: <use> }' — without a kind the slot ` +
        `constrains nothing and the editor has nothing to pick against.`,
    });
  }

  const use = obj.use;
  const isCaseMap =
    !!use && typeof use === "object" && !Array.isArray(use) && "by" in (use as object);
  if (use === undefined) {
    issues.push({
      code: "X_TELO_REF_MISSING_USE",
      manifest,
      path,
      message:
        `x-telo-ref at '${path}' declares no 'use'. The structured form must say what the ` +
        `declaring resource does with the target — one of: ${VALID_USES} — or a ` +
        `'{ by, cases }' map when a sibling config field selects the mode. Only the legacy ` +
        `bare-string spelling ('x-telo-ref: <Kind>') may omit it.`,
    });
  } else {
    for (const token of rawUseTokens(use)) {
      if (isRefUse(token)) continue;
      issues.push({
        code: "X_TELO_REF_INVALID_USE",
        manifest,
        path,
        message:
          `x-telo-ref at '${path}' declares unrecognized use '${String(token)}'. ` +
          `Valid uses: ${VALID_USES}. An unrecognized token would silently degrade the slot ` +
          `to the legacy no-use reading.`,
      });
    }
    if (isCaseMap) {
      const by = (use as Record<string, unknown>).by;
      if (typeof by !== "string" || !by.startsWith("/")) {
        issues.push({
          code: "X_TELO_REF_INVALID_USE",
          manifest,
          path,
          message:
            `x-telo-ref at '${path}' has a 'use' case map whose 'by' is not a JSON Pointer. ` +
            `'by' names a sibling field of the object enclosing the slot, e.g. '/detach'.`,
        });
      }
    }
  }

  // `throwsThrough` is read as `=== true`, so anything else is silently absent —
  // and absent means the declaring resource's catch scope stops enclosing what
  // it holds, so every route under it starts reporting UNCOVERED_THROW_CODE with
  // nothing naming the cause. The same failure `X_TELO_REF_INVALID_USE` exists
  // to prevent, one key over.
  if (obj.throwsThrough !== undefined && typeof obj.throwsThrough !== "boolean") {
    issues.push({
      code: "X_TELO_REF_INVALID_THROWS_THROUGH",
      manifest,
      path,
      message:
        `x-telo-ref at '${path}' declares 'throwsThrough: ${JSON.stringify(obj.throwsThrough)}', ` +
        `which is not a boolean. Only 'true' declares that throws from this slot's target ` +
        `surface through the declaring resource; anything else reads as absent, which ` +
        `silently stops its catch list from enclosing what it holds.`,
    });
  }

  // Read only as a schema object, so anything else is silently absent — the
  // slot would then accept a target returning whatever it likes, which is the
  // mismatch the key was written to rule out.
  if (
    obj.outputType !== undefined &&
    (!obj.outputType || typeof obj.outputType !== "object" || Array.isArray(obj.outputType))
  ) {
    issues.push({
      code: "X_TELO_REF_INVALID_OUTPUT_TYPE",
      manifest,
      path,
      message:
        `x-telo-ref at '${path}' declares 'outputType: ${JSON.stringify(obj.outputType)}', which ` +
        `is not a JSON Schema object. It names the shape the target's output must have ` +
        `(e.g. '{ type: object, required: [output] }'); anything else reads as absent, so the ` +
        `slot would accept a target returning anything.`,
    });
  }

  // Read only as a schema naming its members, so anything else is silently
  // absent and the author's map would be judged as the whole call.
  if (obj.inputType !== undefined && !isHolderInputType(obj.inputType)) {
    issues.push({
      code: "X_TELO_REF_INVALID_INPUT_TYPE",
      manifest,
      path,
      message:
        `x-telo-ref at '${path}' declares 'inputType: ${JSON.stringify(obj.inputType)}', which is ` +
        `not a JSON Schema object naming the members the holder passes under 'properties' ` +
        `(e.g. '{ properties: { time: { x-telo-type: Telo.Timestamp } } }'); anything else reads as ` +
        `absent, so the target would be judged as if the author's map were the whole call.`,
    });
  }

  // Closed, for the reason the token sets are: a misspelled key is indexed by
  // nothing and read by nothing, so it validates, ships, and does exactly what
  // omitting it would.
  for (const key of Object.keys(obj)) {
    if (REF_ANNOTATION_KEYS.has(key)) continue;
    issues.push({
      code: "X_TELO_REF_UNKNOWN_KEY",
      manifest,
      path,
      message:
        `x-telo-ref at '${path}' declares unrecognized key '${key}'. Known keys: ` +
        `${[...REF_ANNOTATION_KEYS].sort().join(", ")}. An unrecognized key is read by nothing, ` +
        `so it has exactly the effect of leaving it out.`,
    });
  }

  return declaredUses(use);
}

/** Every key the structured `x-telo-ref` form accepts — the write side of
 *  `readRefSlot`'s read side. Adding one belongs in both. */
const REF_ANNOTATION_KEYS = new Set([
  "kind",
  "use",
  "inputs",
  "inputType",
  "restInputs",
  "completedWhen",
  "throwsThrough",
  "outputType",
  "outputTo",
  "observes",
  "callsCoReferrers",
  "passes",
]);

/** True when a node is a reference slot: it carries `x-telo-ref` directly or on
 *  an `anyOf`/`oneOf` branch. */
function carriesRefAnnotation(obj: Record<string, unknown>): boolean {
  if (obj["x-telo-ref"] !== undefined) return true;
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = obj[key];
    if (!Array.isArray(branches)) continue;
    if (
      branches.some(
        (b) => b && typeof b === "object" && (b as Record<string, unknown>)["x-telo-ref"] !== undefined,
      )
    ) {
      return true;
    }
  }
  return false;
}

/** Every reference-slot node of a definition schema, with its schema path —
 *  the walk {@link validateRefSlotDeclarations} reports along. */
export function forEachRefSlotNode(
  schema: unknown,
  path: string,
  onSlot: (node: Record<string, unknown>, path: string) => void,
): void {
  walkSchema(schema, path, new Set(), new Set(), onSlot);
}

/** Walk a definition schema, invoking `onSlot` for every node that carries an
 *  `x-telo-ref` (directly or on an `anyOf`/`oneOf` branch — the SLOT is the
 *  node holding the branches, so a branch is never reported twice). Pure-schema
 *  walk, so it needs — and has — a visited guard for cyclic `$defs`. */
function walkSchema(
  node: unknown,
  path: string,
  visited: Set<object>,
  claimedBranches: Set<object>,
  onSlot: (node: Record<string, unknown>, path: string) => void,
): void {
  if (!node || typeof node !== "object") return;
  if (visited.has(node as object)) return;
  visited.add(node as object);
  if (Array.isArray(node)) {
    node.forEach((item, i) => walkSchema(item, `${path}[${i}]`, visited, claimedBranches, onSlot));
    return;
  }
  const obj = node as Record<string, unknown>;
  if (carriesRefAnnotation(obj) && !claimedBranches.has(obj)) {
    onSlot(obj, path);
    for (const key of ["anyOf", "oneOf"] as const) {
      const branches = obj[key];
      if (!Array.isArray(branches)) continue;
      for (const branch of branches) {
        if (branch && typeof branch === "object") claimedBranches.add(branch as object);
      }
    }
  }
  for (const [key, value] of Object.entries(obj)) {
    if (key === "x-telo-ref" || key === "examples" || key === "default") continue;
    walkSchema(value, appendConcreteKey(path, key), visited, claimedBranches, onSlot);
  }
}

export const REST_INPUTS_CODE = "X_TELO_REF_INVALID_REST_INPUTS";

/** A `restInputs` naming no source the remaining inputs come from. */
export interface RestInputsProblem {
  readonly code: typeof REST_INPUTS_CODE;
  /** Schema path of the annotation's carrier, from `at`. */
  readonly path: string;
  readonly message: string;
}

/**
 * Every `x-telo-ref` of a schema whose `restInputs` is not one of
 * {@link REST_INPUTS}: read as absent, it would leave a required input the
 * holder does not pass refused as unsatisfiable. `telo check` reports it at the
 * kind, the kernel at registration (`ERR_X_TELO_REF_INVALID_REST_INPUTS`).
 */
export function restInputsProblems(schema: unknown, at = "schema"): RestInputsProblem[] {
  const out: RestInputsProblem[] = [];
  const judge = (annotation: unknown, path: string): void => {
    if (!annotation || typeof annotation !== "object" || Array.isArray(annotation)) return;
    const value = (annotation as Record<string, unknown>).restInputs;
    if (value === undefined || isRestInputs(value)) return;
    out.push({
      code: REST_INPUTS_CODE,
      path,
      message:
        `x-telo-ref at '${path}' declares 'restInputs: ${JSON.stringify(value)}', which names no source of the ` +
        `target's remaining inputs. Known: ${REST_INPUTS.join(", ")} — the inputs the holder does not pass and ` +
        `the 'inputs:' map does not fill arrive per call as data. Anything else reads as absent, so a required ` +
        `one would be refused as unsatisfiable.`,
    });
  };
  walkSchema(schema, at, new Set(), new Set(), (node, path) => {
    judge(node["x-telo-ref"], path);
    for (const key of ["anyOf", "oneOf"] as const) {
      const branches = node[key];
      if (!Array.isArray(branches)) continue;
      branches.forEach((branch, i) => {
        if (branch && typeof branch === "object") judge((branch as Record<string, unknown>)["x-telo-ref"], `${path}.${key}[${i}]`);
      });
    }
  });
  return out;
}

/** Schema-level checks over one definition/abstract manifest. */
export function validateRefSlotDeclarations(definition: ResourceManifest): RefSlotIssue[] {
  const issues: RefSlotIssue[] = [];
  const schema = (definition as Record<string, unknown>).schema;
  if (!schema || typeof schema !== "object") return issues;

  walkSchema(schema, "schema", new Set(), new Set(), (node, path) => {
    const branchUses: RefUse[][] = [];
    const own = checkAnnotation(node["x-telo-ref"], definition, path, issues);
    if (own) branchUses.push(own);
    for (const key of ["anyOf", "oneOf"] as const) {
      const branches = node[key];
      if (!Array.isArray(branches)) continue;
      branches.forEach((branch, i) => {
        if (!branch || typeof branch !== "object") return;
        const declared = checkAnnotation(
          (branch as Record<string, unknown>)["x-telo-ref"],
          definition,
          `${path}.${key}[${i}]`,
          issues,
        );
        if (declared) branchUses.push(declared);
      });
    }
    const nonEmpty = branchUses.filter((uses) => uses.length > 0);
    if (nonEmpty.length > 1) {
      const first = [...nonEmpty[0]].sort().join(",");
      const disagrees = nonEmpty.some((uses) => [...uses].sort().join(",") !== first);
      if (disagrees) {
        issues.push({
          code: "X_TELO_REF_USE_CONFLICT",
          manifest: definition,
          path,
          message:
            `x-telo-ref branches at '${path}' declare disagreeing uses ` +
            `(${nonEmpty.map((u) => u.join("|")).join(" vs ")}). 'use' is a property of the ` +
            `slot, never of a branch — declare several acceptable kinds as one ` +
            `'kind: [<kinds>]' list with one 'use'.`,
        });
      }
    }
  });

  for (const problem of restInputsProblems(schema)) issues.push({ ...problem, manifest: definition });

  for (const problem of argumentMapDefaultProblems(schema as Record<string, any>)) {
    issues.push({
      code: "ARGUMENT_MAP_DEFAULT_INVALID",
      manifest: definition,
      path: problem.location ? `schema.${problem.location}` : "schema",
      message: problem.message,
    });
  }

  return issues;
}

/**
 * Every reference slot in a schema that holds a function without naming its
 * signature: one constrained to bare `Telo.Callable`, or to a callable kind that
 * declares no signature of its own — `Telo.Function` above all, whose signature
 * is each instance's. Either accepts any function, whatever its parameters.
 *
 * Checked on every kind, because the slot is declared by whoever HOLDS a
 * function, which is usually not a callable; the kernel refuses the same slots
 * at registration through `callableKindIssues`.
 */
export function untypedCallableSlotIssues(
  schema: Record<string, unknown>,
  path: string,
  from: ResourceDefinition,
  resolve: DefResolver,
): Array<{ code: "X_TELO_REF_CALLABLE_UNTYPED"; path: string; message: string }> {
  const out: Array<{ code: "X_TELO_REF_CALLABLE_UNTYPED"; path: string; message: string }> = [];
  walkSchema(schema, path, new Set(), new Set(), (node, at) => {
    const slot = readRefSlot(node);
    if (!slot) return;
    for (const kind of slot.kinds) {
      if (kind !== CALLABLE_ROLE) {
        const target = resolve(kind, from);
        if (!target || !isCallableKind(target, resolve)) continue;
        const signature = resolveSignature(undefined, target, resolve);
        if (signature.params !== undefined || signature.returns !== undefined) continue;
      }
      const what =
        kind === CALLABLE_ROLE
          ? `bare '${CALLABLE_ROLE}'`
          : `'${kind}', a function kind that declares no signature of its own`;
      out.push({
        code: "X_TELO_REF_CALLABLE_UNTYPED",
        path: at,
        message:
          `x-telo-ref at '${at}' constrains to ${what}, which accepts any function whatever its ` +
          `signature. Nothing would then check the arguments the holder passes, so a wrongly typed ` +
          `function passes \`telo check\` and fails at the first call with ERR_INPUT_INVALID. Name a ` +
          `callable abstract that declares the signature this slot needs.`,
      });
    }
  });
  return out;
}

/** Manifest-level check: a `use` case map whose selector is written in CEL.
 *  Reads the built graph's `unresolvedReason`, so the detection lives once, in
 *  `resolveUseAtSite`, and this pass cannot disagree with what consumers saw.
 *  Over every configuration it is the `dynamicSelectors` pass
 *  (`dynamic-selector-findings.ts`). */
export function validateDynamicSelectors(
  allManifests: ResourceManifest[],
  registry: DefinitionRegistry,
  aliases?: AliasResolver,
  aliasesByModule?: Map<string, AliasResolver>,
  graph?: CallGraph,
): RefSlotIssue[] {
  const issues: RefSlotIssue[] = [];
  const callGraph = graph ?? buildCallGraph(allManifests, registry, { aliases, aliasesByModule });
  for (const edge of callGraph.edges) {
    if (edge.unresolvedReason !== "dynamic") continue;
    const from = callGraph.nodes.get(edge.from);
    const owner =
      from?.type === "step" ? callGraph.nodes.get(from.owner) : from;
    if (!owner || owner.type !== "resource") continue;
    // Anchor at the SELECTOR — the field the author must change — not at the
    // ref slot several lines away.
    const selectorPath = pathText(selectorKeysOf(parseKeys(edge.path), edge.unresolved?.by ?? ""));
    issues.push({
      code: "X_TELO_REF_DYNAMIC_SELECTOR",
      manifest: owner.manifest,
      path: selectorPath,
      message: dynamicSelectorMessage(selectorPath, edge.path),
    });
  }
  return issues;
}

/** The message of `X_TELO_REF_DYNAMIC_SELECTOR`: the selector at
 *  `selectorPath` decides the use of the reference at `slotPath`. */
export function dynamicSelectorMessage(selectorPath: string, slotPath: string): string {
  return (
    `The mode selector at '${selectorPath}' is a CEL expression, so which 'use' holds ` +
    `for the reference at '${slotPath}' cannot be resolved statically. The selector must ` +
    `be a literal or take its schema default — a call graph known only at runtime is not ` +
    `statically analyzable. Write the mode as a literal, or split the wiring into one ` +
    `resource per mode.`
  );
}

/**
 * What a slot declares about a call against the roles its kinds admit: a slot
 * admitting a role entered through `run` — with no arguments, answering nothing
 * — declares nothing the holder passes (`passes`, `restInputs`, `inputType`) and
 * nothing about an answer (`outputType`, `outputTo`). Each is refused under
 * that key's own code. `rolesOf` answers the roles a slot kind admits, or
 * undefined while it is unresolved; it is asked only of a slot declaring one of
 * those keys.
 */
export function slotRoleProblems(
  schema: unknown,
  /** The kind as a message names it (`'Holder'`). */
  label: string,
  rolesOf: (kind: string) => readonly string[] | undefined,
): { code: string; path: string; message: string }[] {
  const out: { code: string; path: string; message: string }[] = [];
  forEachRefSlotNode(schema, "schema", (node, path) => {
    const slot = readRefSlot(node);
    if (!slot) return;
    const declared = [slot.passes, slot.restInputs, slot.inputType, slot.outputType, slot.outputTo].some((key) => key !== undefined);
    if (!declared) return;
    const roles = [...new Set(slot.kinds.flatMap((kind) => rolesOf(kind) ?? []))];
    const task = roles.find((role) => entryPointOf(role) === "run");
    if (!task) return;
    const refuse = (code: string, key: string, why: string) =>
      out.push({
        code,
        path,
        message:
          `${label}: x-telo-ref at '${path}' declares '${key}', but its kind admits '${task}', which ${why} — ` +
          `name 'Telo.Operation', or a kind extending it, where the holder ${key.startsWith("output") ? "uses the answer" : "passes arguments"}.`,
      });
    if (slot.passes !== undefined) refuse(PASSES_CODE, "passes", "is entered with no arguments");
    if (slot.restInputs !== undefined) refuse(REST_INPUTS_CODE, "restInputs", "is entered with no arguments");
    if (slot.inputType !== undefined) refuse("X_TELO_REF_INVALID_INPUT_TYPE", "inputType", "is entered with no arguments");
    if (slot.outputType !== undefined) refuse("X_TELO_REF_INVALID_OUTPUT_TYPE", "outputType", "answers nothing");
    if (slot.outputTo !== undefined) refuse(OUTPUT_TO_CODE, "outputTo", "answers nothing");
  });
  return out;
}
