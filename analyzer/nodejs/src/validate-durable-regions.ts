/**
 * Static checks over durable regions — everything that keys off the `replayed`
 * and `idempotent` zone attributes.
 *
 * All of them are consumers of the ONE containment walk
 * (`resolve-zone-containment.ts`), parameterized over the attribute that opens
 * the region. The zones differ in what they forbid, not in how their contents
 * are found, and no check here names a kind: the durable-execution module is not part of
 * the analyzer's surface, which is what the topology-driven constraint requires
 * and what makes going native cost a module rather than an analyzer change.
 *
 * **Enforced at runtime, warned early.** Every rule below may under-approximate
 * — an edge the call graph cannot see is invisible here — and the runtime is the
 * real enforcement. The static half moves a failure to `telo check` for the
 * paths it can see, which is worth having and is not a guarantee. Where a rule
 * cannot be sound it is a warning rather than an error.
 *
 * Browser-safe: no Node built-ins.
 */
import { appendConcreteKey } from "@telorun/sdk";
import { stampedIn } from "./analysis-families.js";
import type { ResourceManifest } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import { auditCalls, buildCelEnvironment, isTaggedSentinel, celExpressionsOf } from "@telorun/templating";
import type { CallGraph, CallGraphNode, StepGraphNode } from "./call-graph.js";
import { moduleNamesEnvironment } from "./cel-environment.js";
import { auditFlagsOf, renderChain, type CallableFlags } from "./callable-flags.js";
import { moduleCallNamesOf } from "./module-call-names.js";
import { messageSubject } from "./declaration-label.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { liveValueIn } from "./serializable-slot.js";
import { effectiveContractField } from "./extends-resolution.js";
import { valueDerivedContract } from "./value-derived-contract.js";
import { registeredKinds } from "./zone-kinds.js";
import {
  findZoneRegions,
  type DefinitionLookup,
  type KindSchemaOf,
  type ZoneRegion,
} from "./resolve-zone-containment.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo";

/**
 * The impure functions one CEL source actually CALLS, in source order.
 *
 * Parsed, never text-matched. A regex over the source is wrong in both
 * directions and in exactly the ways this repo has already retired elsewhere:
 * it fires on a function name inside a string literal, on an unrelated receiver
 * method that happens to share a name, and on text inside an interpolation it
 * has no business reading — while `analyze` already returns every call site the
 * parser found, each carrying the `deterministic` flag resolved from the
 * registry. One expression, one verdict, and it is the engine's.
 *
 * `deterministic === false` specifically: `undefined` means the name resolved to
 * nothing, or to a function carrying no determinism metadata, and absent is not
 * "impure" any more than it is "pure" — a name the registry cannot account for
 * is `CEL_UNKNOWN_FUNCTION`'s to report, not this rule's to guess at.
 */
export function impureCalls(
  source: string,
  moduleNames: ReadonlySet<string>,
  moduleCallFlags: (qualified: string) => CallableFlags | undefined,
): string[] {
  // Read against the module's own names, so a call written `Billing.now(x)`
  // resolves to a module rather than inheriting the catalog `now()`'s flag.
  // What a module function's determinism IS is derived from the callable it
  // resolves to, and named by the chain to the leaf that decided it.
  const env = moduleNamesEnvironment(CEL_ENV, moduleNames);
  const parsed = env.parse(source);
  if (parsed.diagnostics.length > 0) {
    // Unparseable CEL is `CEL_SYNTAX_ERROR`'s to report, and it will be, from
    // the pass that owns the expression. Reporting nothing here is right:
    // guessing at the calls in text that does not parse is exactly the
    // text-matching this replaced.
    return [];
  }
  const labels: string[] = [];
  for (const call of auditCalls(source, parsed.root, env, auditFlagsOf(moduleCallFlags)).calls) {
    if (call.deterministic !== false) continue;
    const label = call.moduleCall
      ? renderChain(moduleCallFlags(call.name)?.nondeterministicVia ?? [call.name])
      : `${call.name}()`;
    if (!labels.includes(label)) labels.push(label);
  }
  return labels;
}

/** One environment for the whole pass: it carries the function registry, which
 *  is what resolves a call's determinism, and nothing manifest-specific — the
 *  typed scope belongs to the CEL validation pass, which asks a different
 *  question of the same expressions. */
const CEL_ENV = buildCelEnvironment();

/** Every CEL source string reachable in a value tree, with the path that holds
 *  it. Stops at nested `{ kind }` declarations, which belong to another
 *  resource. */
function celSources(value: unknown, path: string, out: Array<[string, string]>): void {
  if (!value || typeof value !== "object") return;
  // By the time this pass runs the loader has PRECOMPILED every tagged scalar,
  // so the common shape is a CompiledValue carrying its tag; a round-trip
  // consumer (the editor) holds the unprecompiled sentinel. Either way the
  // engine says where the CEL is — the whole scalar for `!cel`, each hole for a
  // tag with holes — since handing an interpolation's text to a CEL parser
  // fails and would silently report no calls at all.
  if (isTaggedSentinel(value)) {
    for (const expression of celExpressionsOf(value.engine, value.source)) {
      out.push([path, expression]);
    }
    return;
  }
  if (isCompiledValue(value)) {
    if (typeof value.source === "string") out.push([path, value.source]);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => celSources(item, `${path}[${i}]`, out));
    return;
  }
  // STOP at a nested resource declaration. Skipping the `kind` key alone was not
  // that: it walked straight into the declaration's own configuration and
  // reported its CEL against the enclosing resource, which is both the wrong
  // anchor and a claim about a region that expression is not in. The boundary is
  // the presence of `kind`, the same line Phase-5 injection and the include walk
  // already draw.
  const record = value as Record<string, unknown>;
  if (path && typeof record.kind === "string") return;
  for (const [key, child] of Object.entries(record)) {
    if (key === "kind" || key === "metadata") continue;
    celSources(child, appendConcreteKey(path, key), out);
  }
}

/**
 * `DURABLE_NONDETERMINISM` — impure CEL inside an `idempotent` region.
 *
 * **It keys on `idempotent`, and only there does it say something true.** Impure
 * CEL in a *journaled* position is not a defect at all — it is the correct
 * semantic: `now()` in a step's inputs is recorded on first execution and
 * replayed identically, which is exactly what a durable timestamp should do.
 *
 * What makes the idempotent case different is that such a region re-runs on
 * resume with its prior effects INTACT, because nothing discarded them — the
 * region's whole claim is that re-running is a no-op. Impure CEL falsifies
 * exactly that claim: `uuid()` as a key writes record A on the first pass and
 * record B on the second, so the re-run is not a no-op and the assertion the
 * author signed is false. The diagnostic can therefore say precisely that.
 *
 * **`atomic` is the wrong trigger, in both directions.** Too wide: collapse
 * there is conditional on a runtime attestation, so a transaction sharing the
 * journal's own transaction is NOT collapsed and its decisions genuinely are
 * journaled — a static trigger would fire on the configuration this design
 * recommends. Too narrow: an atomic zone that does re-run is a RETRY, not a
 * replay — its effects were discarded, so a fresh timestamp is simply a fresh
 * attempt.
 */
function checkNondeterminism(
  region: ZoneRegion,
  graph: CallGraph,
  reportModules: ReadonlySet<string>,
  moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>,
  moduleCallFlags: DurableRegionArgs["moduleCallFlags"],
  diagnostics: AnalysisDiagnostic[],
): void {
  for (const { node } of region.contents.values()) {
    const [manifest, base, prefix] = celScopeOf(node, graph);
    if (!manifest || !owned(manifest, reportModules)) continue;
    const found: Array<[string, string]> = [];
    celSources(base, prefix, found);
    for (const [path, source] of found) {
      for (const fn of impureCalls(
        source,
        moduleCallNamesOf(moduleCallNames, manifest),
        (qualified) => moduleCallFlags(manifest, qualified),
      )) {
        diagnostics.push(
          nondeterminismDiagnostic({
            fn,
            provider: region.provider,
            reason: region.reason,
            anchor: { kind: manifest.kind as string, name: manifest.metadata?.name as string, manifest },
            path,
          }),
        );
        // One diagnostic per expression: naming every impure call in a single
        // expression would repeat one fix several times.
        break;
      }
    }
  }
}

/**
 * `DURABLE_DETACH_FORBIDDEN` — a detached dispatch inside a `replayed` region.
 *
 * Journal-on-completion would record the DISPATCH as done while the work runs
 * on, so a resume skips it and a crash loses it — durability's exact inverse.
 *
 * The replacement is better than what it forbids, which is why this is an error
 * rather than a warning: what an author wants there is a nested durable run
 * started without awaiting, so the step's outcome is a journalable run id, the
 * child gets its own identity and its own durability, and nothing is lost on
 * either side. That is what Temporal's child workflows and Restate's one-way
 * send already are.
 *
 * It keys off the dispatch BEING detached rather than off any kind, so it covers
 * a detaching decorator's configured mode as readily as an explicit detach.
 */
function checkDetach(
  region: ZoneRegion,
  reportModules: ReadonlySet<string>,
  diagnostics: AnalysisDiagnostic[],
): void {
  for (const boundary of region.boundaries) {
    if (!boundary.escaping.includes("detached")) continue;
    if (!owned(boundary.from.manifest, reportModules)) continue;
    diagnostics.push(
      detachDiagnostic({ from: boundary.from, slot: boundary.edge.slot, path: boundary.edge.path, provider: region.provider }),
    );
  }
}

/**
 * `DURABLE_UNJOURNALABLE_RESULT` — a live value in a journaled position.
 *
 * A live handle is consumed by reading, so it exists exactly once and a
 * recording of it is a recording of nothing. The rule keys off the `live` field
 * of the value-type vocabulary rather than off a type NAME, for the reason that
 * vocabulary is data: a live type added later is covered by its entry alone, and
 * the analyzer names a representation rather than a type.
 *
 * A WARNING rather than an error, and the runtime is the gate: what a step
 * actually produces is only as knowable as its declared contract, and a kind
 * that declares none falls back to a permissive shape that proves nothing. The
 * runtime raises `ERR_DURABLE_UNJOURNALABLE_VALUE` at the step path that
 * produced the value, which is as actionable and is true regardless of what was
 * declared.
 */
function checkUnjournalableResults(
  region: ZoneRegion,
  resolveDef: DefinitionLookup,
  graph: CallGraph,
  reportModules: ReadonlySet<string>,
  diagnostics: AnalysisDiagnostic[],
): void {
  for (const { node } of region.contents.values()) {
    if (node.type !== "step") continue;
    for (const edge of graph.edgesFrom(node.id)) {
      const target = edge.to ? graph.nodes.get(edge.to) : undefined;
      if (!target || target.type !== "resource") continue;
      const def = resolveDef(
        target.kind,
        (target.manifest.metadata as { module?: string } | undefined)?.module,
        target,
      );
      const declared =
        (target.manifest as Record<string, unknown>).outputType ??
        (def as Record<string, unknown> | undefined)?.outputType;
      if (!isLiveSchema(declared)) continue;
      const owner = graph.nodes.get((node as StepGraphNode).owner);
      const manifest = owner?.type === "resource" ? owner.manifest : target.manifest;
      if (!owned(manifest, reportModules)) continue;
      diagnostics.push(
        unjournalableDiagnostic({
          step: (node as StepGraphNode).name ?? (node as StepGraphNode).path,
          path: (node as StepGraphNode).path,
          target,
          provider: region.provider,
          anchor: { kind: manifest.kind as string, name: manifest.metadata?.name as string, manifest },
        }),
      );
    }
  }
}

/**
 * `DURABLE_CONTRACT_REQUIRED` — a journaled step whose target declares no
 * `outputType`.
 *
 * A target whose kind types its result from the resource's own value slot (a
 * sequence's `outputs:` keys, `valueDerivedContract` — the reader that types
 * `steps.<step>.result`) has a contract and is not reported.
 *
 * What the step records is only as checkable as the contract it was declared
 * against, so a target with none leaves `DURABLE_UNJOURNALABLE_RESULT` blind.
 * The contract is the instance's own, else the nearest along `extends`.
 *
 * A WARNING: a declared open object would satisfy it while proving nothing, and
 * a recommended shape (a transaction) declares none. The runtime refusal
 * (`ERR_DURABLE_UNJOURNALABLE_VALUE`) is the gate. A step inside an idempotent
 * region is exempt — that region collapses, so the step has no entry of its own.
 */
function checkMissingContracts(
  region: ZoneRegion,
  collapsed: ReadonlySet<string>,
  resolveDef: DefinitionLookup,
  schemaOf: KindSchemaOf,
  graph: CallGraph,
  reportModules: ReadonlySet<string>,
  diagnostics: AnalysisDiagnostic[],
): void {
  for (const { node } of region.contents.values()) {
    if (node.type !== "step" || collapsed.has(node.id)) continue;
    for (const edge of graph.edgesFrom(node.id)) {
      const target = edge.to ? graph.nodes.get(edge.to) : undefined;
      if (!target || target.type !== "resource") continue;
      const def = resolveDef(
        target.kind,
        (target.manifest.metadata as { module?: string } | undefined)?.module,
        target,
      );
      if (!def) continue;
      const own = (target.manifest as Record<string, unknown>).outputType;
      if (own !== undefined && own !== null) continue;
      const declared = effectiveContractField(def, registeredKinds(resolveDef), "outputType");
      if (declared !== undefined && declared !== null) continue;
      const authorSchema = schemaOf(def) ?? {};
      if (valueDerivedContract(target.manifest, authorSchema, "outputType")) continue;
      const owner = graph.nodes.get((node as StepGraphNode).owner);
      const manifest = owner?.type === "resource" ? owner.manifest : target.manifest;
      if (!owned(manifest, reportModules)) continue;
      diagnostics.push(
        contractRequiredDiagnostic({
          step: (node as StepGraphNode).name ?? (node as StepGraphNode).path,
          path: (node as StepGraphNode).path,
          target,
          provider: region.provider,
          anchor: { kind: manifest.kind as string, name: manifest.metadata?.name as string, manifest },
          takesOutputType: Boolean((authorSchema.properties as Record<string, unknown> | undefined)?.outputType),
        }),
      );
    }
  }
}

/** A journaled step whose target declares no output contract. */
export function contractRequiredDiagnostic(args: {
  step: string;
  path: string;
  target: Shown;
  provider: Shown;
  anchor: Named;
  takesOutputType: boolean;
}): AnalysisDiagnostic {
  const { step, path, target, provider, anchor, takesOutputType } = args;
  const remedy = takesOutputType
    ? `Declare an outputType on the target or its kind; a value that cannot be recorded ` +
      `still fails at runtime with ERR_DURABLE_UNJOURNALABLE_VALUE.`
    : `${kindOf(target)} does not take an outputType, so the value is checked at runtime: ` +
      `a value that cannot be recorded fails with ERR_DURABLE_UNJOURNALABLE_VALUE at ` +
      `the step that produced it.`;
  return stampedIn("durableContracts", {
    severity: DiagnosticSeverity.Warning,
    code: "DURABLE_CONTRACT_REQUIRED",
    source: SOURCE,
    message:
      `Step '${step}' invokes ${kindOf(target)} '${target.name}', which declares no outputType, inside a durable ` +
      `region (${kindOf(provider)} '${provider.name}'). The step's result is ` +
      `recorded and replayed, and without a declared output nothing can check statically ` +
      `that it is a value that can be written down. ${remedy}`,
    data: {
      resource: { kind: anchor.kind, name: anchor.name },
      filePath: (anchor.manifest.metadata as { source?: string } | undefined)?.source,
      path,
    },
  });
}

/** Does this declared type hold a live value — at its root or at any depth —
 *  read through the one walk `x-telo-serializable` uses. A type field's inline
 *  `{ kind, schema }` form is read as its schema. */
export function isLiveSchema(schema: unknown): boolean {
  if (!schema || typeof schema !== "object") return false;
  const inner = (schema as Record<string, unknown>).schema;
  const declared = inner && typeof inner === "object" && !("x-telo-type" in schema) ? inner : schema;
  return liveValueIn(declared) !== undefined;
}

/**
 * Where a node's CEL lives, and which manifest a diagnostic about it anchors on.
 *
 * A STEP is where most of a body's CEL actually is — a step's `inputs`, its
 * `when`, a branch predicate — and a step node carries no manifest of its own,
 * so it anchors on the resource whose body declares it. Reading only resource
 * nodes would have made this check silent for exactly the position it exists to
 * cover.
 */
function celScopeOf(
  node: CallGraphNode,
  graph: CallGraph,
): [ResourceManifest | undefined, unknown, string] {
  if (node.type === "resource") return [node.manifest, node.manifest, ""];
  const owner = graph.nodes.get(node.owner);
  const manifest = owner?.type === "resource" ? owner.manifest : undefined;
  return [manifest, node.step, node.path];
}

/**
 * Is this manifest the entry's to fix?
 *
 * Scoped by the manifest's own DECLARING MODULE, not by its file path: a
 * published dependency's body is not the consumer's to fix (the
 * `X_TELO_REF_UNRESOLVED` precedent), and a path is not the module — a fixture
 * nested under one module's directory belongs to its own.
 */
function owned(manifest: ResourceManifest, reportModules: ReadonlySet<string>): boolean {
  const module = (manifest.metadata as { module?: string } | undefined)?.module;
  return !module || reportModules.size === 0 || reportModules.has(module);
}

type Named = { kind: string; name: string; manifest: ResourceManifest };
type Shown = { kind: string; name: string; manifest?: ResourceManifest };

/** A node's kind as its file spells it. */
const kindOf = (node: Shown): string => (node.manifest ? printedKindOf(node.manifest) : node.kind);

/** Impure CEL inside an `idempotent` region. */
export function nondeterminismDiagnostic(args: { fn: string; provider: Named; reason: string; anchor: Named; path: string }): AnalysisDiagnostic {
  const { fn, provider, reason, anchor, path } = args;
  return {
    severity: DiagnosticSeverity.Error,
    code: "DURABLE_NONDETERMINISM",
    source: SOURCE,
    message:
      `'${fn}' is evaluated inside a region declared idempotent by ` +
      `${kindOf(provider)} '${provider.name}' — "${reason}". A ` +
      `region with that claim re-runs on a resume with its earlier effects intact, ` +
      `so an expression that produces a different value each time makes the ` +
      `re-run something other than a no-op and the claim false. Pin the value ` +
      `once for the region instead of computing it per pass. A native function ` +
      `counts as deterministic only where its kind declares \`deterministic: true\`.`,
    data: {
      resource: { kind: anchor.kind, name: anchor.name },
      filePath: (anchor.manifest.metadata as { source?: string } | undefined)?.source,
      path,
    },
  };
}

/** A detached dispatch inside a `replayed` region. */
export function detachDiagnostic(args: { from: Named; slot: string; path: string; provider: Named }): AnalysisDiagnostic {
  const { from, slot, path, provider } = args;
  return {
    severity: DiagnosticSeverity.Error,
    code: "DURABLE_DETACH_FORBIDDEN",
    source: SOURCE,
    message:
      `${messageSubject(from.manifest, `${kindOf(from)} '${from.name}'`)} dispatches '${slot}' ` +
      `detached inside a durable region (${kindOf(provider)} ` +
      `'${provider.name}'). Progress is recorded when a step COMPLETES, so a ` +
      `detached dispatch would be recorded as done while its work was still running — ` +
      `a resume would skip it and a crash would lose it, which is the opposite of what ` +
      `durability provides. Start a nested durable run instead and let the step record ` +
      `its run id: the work keeps its own identity and its own recovery, and nothing is ` +
      `awaited.`,
    data: {
      resource: { kind: from.kind, name: from.name },
      filePath: (from.manifest.metadata as { source?: string } | undefined)?.source,
      path,
    },
  };
}

/** A step in a `replayed` region invoking a resource whose output is live. */
export function unjournalableDiagnostic(args: { step: string; path: string; target: Named; provider: Named; anchor: Named }): AnalysisDiagnostic {
  const { step, path, target, provider, anchor } = args;
  return {
    severity: DiagnosticSeverity.Warning,
    code: "DURABLE_UNJOURNALABLE_RESULT",
    source: SOURCE,
    message:
      `Step '${step}' invokes ` +
      `${kindOf(target)} '${target.name}', whose declared output holds a live value, inside a ` +
      `durable region (${kindOf(provider)} '${provider.name}'). A live handle ` +
      `is produced by consuming it, so it cannot be recorded and replayed — the run will ` +
      `fail at this step with ERR_DURABLE_UNJOURNALABLE_VALUE. Collect what you need ` +
      `from it into a plain value inside the step, or move the streaming work outside ` +
      `the durable body.`,
    data: {
      resource: { kind: anchor.kind, name: anchor.name },
      filePath: (anchor.manifest.metadata as { source?: string } | undefined)?.source,
      path,
    },
  };
}

export interface DurableRegionArgs {
  graph: CallGraph;
  resolveDef: DefinitionLookup;
  schemaOf: KindSchemaOf;
  /** Only report against modules the entry owns — a published dependency's body
   *  is not the consumer's to fix, the `X_TELO_REF_UNRESOLVED` precedent. */
  reportModules: ReadonlySet<string>;
  /** CEL call names per declaring module, so a module call in a replayed region
   *  is not read as the catalog function of the same bare name. */
  moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>;
  /** The derived flags of the function a module call, written in `caller`'s
   *  module, reaches (`callable-flags.ts`). */
  moduleCallFlags: (caller: ResourceManifest, qualified: string) => CallableFlags | undefined;
}

/** Every durable-region diagnostic, over one graph. */
export function validateDurableRegions(args: DurableRegionArgs): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];

  const idempotent = findZoneRegions(args.graph, args.resolveDef, "idempotent", args.schemaOf);
  const collapsed = new Set(idempotent.flatMap((r) => [...r.contents.keys()]));

  for (const region of findZoneRegions(args.graph, args.resolveDef, "replayed", args.schemaOf)) {
    checkDetach(region, args.reportModules, diagnostics);
    checkMissingContracts(
      region,
      collapsed,
      args.resolveDef,
      args.schemaOf,
      args.graph,
      args.reportModules,
      diagnostics,
    );
    checkUnjournalableResults(
      region,
      args.resolveDef,
      args.graph,
      args.reportModules,
      diagnostics,
    );
  }
  for (const region of idempotent) {
    checkNondeterminism(
      region,
      args.graph,
      args.reportModules,
      args.moduleCallNames,
      args.moduleCallFlags,
      diagnostics,
    );
  }

  return diagnostics;
}

/**
 * `DURABLE_NONDETERMINISM` for a READ: an expression inside an idempotent region
 * reading a value whose type varies with time (the clock), judged where the CEL
 * scope typed it (`timeVarying`) and named by the expression itself. An expression
 * the call rule already refuses is left to it, so one expression is one finding.
 */
export function validateTimeVaryingReads(
  args: DurableRegionArgs & { timeVarying: (manifest: ResourceManifest, path: string) => boolean },
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const region of findZoneRegions(args.graph, args.resolveDef, "idempotent", args.schemaOf)) {
    for (const { node } of region.contents.values()) {
      const [manifest, base, prefix] = celScopeOf(node, args.graph);
      if (!manifest || !owned(manifest, args.reportModules)) continue;
      const found: Array<[string, string]> = [];
      celSources(base, prefix, found);
      const reported = new Set<string>();
      for (const [path, source] of found) {
        if (reported.has(path) || !args.timeVarying(manifest, path)) continue;
        const names = moduleCallNamesOf(args.moduleCallNames, manifest);
        if (impureCalls(source, names, (qualified) => args.moduleCallFlags(manifest, qualified)).length > 0) continue;
        reported.add(path);
        diagnostics.push(
          nondeterminismDiagnostic({
            fn: source,
            provider: region.provider,
            reason: region.reason,
            anchor: { kind: manifest.kind as string, name: manifest.metadata?.name as string, manifest },
            path,
          }),
        );
      }
    }
  }
  return diagnostics;
}

/** Re-exported so a consumer can name a region without importing two files. */
export type { ZoneRegion };
