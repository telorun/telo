import { importerDefResolver } from "./extends-resolution.js";
import { localRefName } from "./ref-sentinel-target.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededMessage } from "./schema-validation.js";
import { isEntryOwned } from "./entry-ownership.js";
import { nearestName } from "./nearest-name.js";
import { isKindDocument } from "./kind-declaration.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { inheritedCapability, type DefResolver } from "./extends-resolution.js";
import { substituteDecodedCelFields } from "./plain-literal-decoding.js";
import type { StandIns } from "./stand-in-findings.js";
import { forEachStep, stepBodiesOf } from "./step-bodies.js";
import { templateTargetProblems } from "./template-targets.js";
import { isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { accessorFields, accessorProblems, readsOnlySelf } from "./accessor-binding.js";
import { kindCelEvalSites } from "./eval-paths.js";
import type { AliasResolver, ModuleScopes } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { isRefSourceSpelling, refSentinelTarget } from "./ref-sentinel-target.js";
import { isValueAtSlot } from "./reference-field-map.js";
import { ownValuePositions } from "./own-value-positions.js";
import { templateBodies } from "./template-body.js";
import { quotingIssue } from "./quoted-place.js";
import { parseKeys } from "./template-expansion.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { computedRefSlots, refSlotComputedReason } from "./ref-slot-computed.js";
import type { CallableSlotContext } from "./callable-slot.js";
import { callableSlotContextOf, referentKindErrors } from "./validate-references.js";
import {
  DiagnosticSeverity,
  DiagnosticTag,
  type AnalysisDiagnostic,
  type DiagnosticFix,
} from "./types.js";

const SOURCE = "telo-analyzer";

/** What a template body's bare `!ref` reaches beyond its siblings. */
export interface TemplateBodyReach {
  /** Where `!ref <target>` in a body of `module` names no sibling present
   *  (`siblings`) and no resource of the module, each with the name it
   *  suggests from `candidates` — the entries the author wrote — and the
   *  module's resources; none where `suggest` is false. */
  unknown(
    module: string | undefined,
    target: string,
    siblings: readonly string[],
    candidates: readonly string[],
    suggest: boolean,
  ): readonly { readonly suggestion: string | undefined; readonly held: unknown }[];
  /** The resources of `module` named `target`, each with where it holds —
   *  what a body's bare `!ref` reaches when no sibling bears the name. */
  referents(module: string | undefined, target: string): readonly { readonly manifest: ResourceManifest; readonly held: unknown }[];
  /** What a function standing in for a callable abstract is judged with. */
  callableSlots(): CallableSlotContext;
  /** Told each finding it gives rise to, with where it holds. */
  placed?(diagnostic: AnalysisDiagnostic, held: unknown): void;
}

/** The four slots a `Telo.Definition` names its dispatch target in.
 *
 *  WHAT THE TARGET'S CAPABILITY IS IS DELIBERATELY NOT CHECKED. The kernel tests
 *  METHOD PRESENCE at dispatch (`entry.instance?.invoke`), so a declared
 *  capability says nothing about whether a dispatch works — the same structural
 *  -versus-nominal split that keeps `use` uncross-constrained against a slot's
 *  target. A check here read `Telo.Sequence`'s `capability: Telo.Runnable` and
 *  rejected a shipping module whose sequence implements `invoke()`
 *  over an inputs/outputs contract and dispatches correctly. Trimming the refused
 *  set would only move that: any controller may expose a method its capability
 *  does not name, and a template body is exactly where that is done on purpose. */
const DISPATCH_SLOTS = ["invoke", "run", "provide", "mount"] as const;

/**
 * A TEMPLATE BODY IS WRITTEN LIKE EVERY OTHER MANIFEST, AND CHECKED LIKE ONE.
 *
 * A `Telo.Definition` is in both reference skip sets — its body holds
 * declarations of OTHER kinds, and its dispatch slots carry no `x-telo-ref` — so
 * no reference pass reached it, and each rule about it was added per construct:
 * `provide:` and `mount:` had a target check for the `{ kind, name }` object
 * form, `!ref` had one that switched itself off for any definition with a
 * CEL-named entry, and `invoke:` / `run:` had none. What was tagged was caught
 * and what was a plain name was resolved by the kernel alone. This pass is the
 * one reader of a body's reference surface, and it rests on one spelling:
 *
 *  - every `resources:` entry is named by a LITERAL (`TEMPLATE_ENTRY_NAME_DYNAMIC`).
 *    Each instance of a template owns its children in a child context of its
 *    own, so a per-instance suffix (`self.name + '-query'`) buys nothing — and a
 *    `!ref` is looked up verbatim, so a CEL-named sibling is one nothing can name;
 *  - a dispatch slot is `!ref <entry>` naming an entry
 *    (`TEMPLATE_DISPATCH_UNKNOWN`); the legacy spellings are deprecated rather
 *    than refused, since published artifacts carry them. What the target's
 *    CAPABILITY is stays unchecked — see `DISPATCH_SLOTS`;
 *  - a reference slot INSIDE an entry follows the rule every other slot does —
 *    `!ref` or an inline declaration, never `{ kind, name }` or a bare string
 *    (`INVALID_REFERENCE_FORM`) — and a bare `!ref` names a sibling or a
 *    resource of the defining module (`TEMPLATE_REF_UNKNOWN`). Slots are found
 *    through the nested kind's own reference reach, resolved in the DEFINING module's
 *    alias scope, since that is where the body's kinds are written.
 *
 * Entry-module-scoped by default, like every other declaration check: a
 * published dependency's template body is not the consumer's to fix. An
 * analysis also judges each dependency definition it reaches (`reads`), whose
 * findings it never reports. Browser-safe.
 */
export function validateTemplateBody(
  manifests: ResourceManifest[],
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: ReadonlySet<string>,
  /** The loop bindings in scope at a path of a definition's expanded body: a
   *  bare `<binding>.value.<path>` there forwards what the consumer wrote, as a
   *  bare `self.<path>` does. */
  bindingsAt?: (definition: ResourceManifest, path: string) => readonly string[],
  /** What a body's bare `!ref` reaches beyond its siblings; by default the
   *  resources `manifests` declares. */
  reach?: TemplateBodyReach,
  /** The entries a definition's body declares as written — every way of
   *  deciding it — which its messages list; by default those it holds. */
  writtenOf?: (definition: ResourceManifest) => readonly string[] | undefined,
  /** The definitions judged; by default the entry's own. */
  reads?: (definition: ResourceManifest) => boolean,
): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];
  const scopes: ModuleScopes = { aliasesByModule, rootModules };

  // A definition forwarded from an imported library is that library's to fix.
  // Every named instance, by declaring module — what a body's bare `!ref` may
  // reach beside its siblings. A manifest with no stamp belongs to the entry.
  const instancesByModule = new Map<string | undefined, Map<string, ResourceManifest>>();
  for (const m of manifests) {
    const name = m.metadata?.name;
    if (typeof name !== "string") continue;
    if (m.kind === "Telo.Import") continue;
    if (isKindDocument(m)) continue;
    if (m.kind === "Telo.Library" || m.kind === "Telo.Application") continue;
    const mod = (m.metadata as { module?: string } | undefined)?.module;
    let byName = instancesByModule.get(mod);
    if (!byName) instancesByModule.set(mod, (byName = new Map()));
    if (!byName.has(name)) byName.set(name, m);
  }
  const bodyReach: TemplateBodyReach = reach ?? {
    unknown: (module, target, siblings, candidates, suggest) => {
      const instances = instancesByModule.get(module) ?? new Map<string, ResourceManifest>();
      if (siblings.includes(target) || instances.has(target)) return [];
      return [{ suggestion: suggest ? nearestName(target, [...new Set([...candidates, ...instances.keys()])]) : undefined, held: true }];
    },
    referents: (module, target) => {
      const manifest = instancesByModule.get(module)?.get(target);
      return manifest ? [{ manifest, held: true }] : [];
    },
    callableSlots: callableSlotContextOf(manifests, registry, aliases, aliasesByModule),
  };

  for (const m of manifests) {
    if (m.kind !== "Telo.Definition") continue;
    const meta = m.metadata as { name?: string; module?: string; source?: string } | undefined;
    const name = meta?.name;
    if (!name) continue;
    if (reads ? !reads(m) : !isEntryOwned(m, rootModules)) continue;

    const bodies = (m as Record<string, unknown>).resources;
    const resourceRef = { kind: m.kind, name };
    const filePath = meta?.source;
    const label = `${m.kind}/${name}`;
    const report = (code: string, path: string, message: string, fix?: DiagnosticFix) =>
      out.push({
        severity: DiagnosticSeverity.Error,
        code,
        source: SOURCE,
        message: `${label}: ${message}`,
        data: {
          resource: resourceRef,
          filePath,
          path,
          ...(fix ? { fix } : {}),
        },
      });
    const subject = label;

    /** A spelling the kernel still READS. Warning-grade because refusing it
     *  would break every app pinning a version that carries it, and tagged so an
     *  editor strikes it through rather than merely colouring it — the
     *  `DEPRECATED_KIND` shape, for the same reason. */
    const deprecate = (code: string, path: string, message: string) =>
      out.push({
        severity: DiagnosticSeverity.Warning,
        code,
        source: SOURCE,
        message: `${label}: ${message}`,
        tags: [DiagnosticTag.Deprecated],
        data: { resource: resourceRef, filePath, path },
      });

    const entries = Array.isArray(bodies) ? bodies : [];
    // Entries extraction produced from an inline declaration: the slot it came
    // from now names it as `{ kind, name }`, which the author never wrote.
    const extracted = new Set(
      entries
        .filter((entry) => (entry as { metadata?: { xTeloOrigin?: unknown } })?.metadata?.xTeloOrigin)
        .map((entry) => (entry as { metadata: { name: string } }).metadata.name),
    );
    const siblings: string[] = [];
    let anyDynamic = false;
    entries.forEach((entry, i) => {
      const entryName = (entry as { metadata?: { name?: unknown } } | undefined)?.metadata?.name;
      if (typeof entryName === "string") {
        // The kernel registers every entry into one child context by name, and
        // refuses the second with ERR_DUPLICATE_RESOURCE.
        if (siblings.includes(entryName)) {
          report(
            "DUPLICATE_RESOURCE_NAME",
            `resources[${i}].metadata.name`,
            `two 'resources:' entries are named '${entryName}'. Every entry of a template body ` +
              `is created in one scope, by name — rename one of them.`,
          );
        }
        siblings.push(entryName);
        return;
      }
      if (entryName === undefined) return;
      anyDynamic = true;
      deprecate(
        "DEPRECATED_TEMPLATE_ENTRY_NAME",
        `resources[${i}].metadata.name`,
        `a 'resources:' entry named by ${describeDynamic(entryName)} is deprecated — name it ` +
          `with a literal and dispatch to it with '!ref'. Each instance of a template owns its ` +
          `children in a child context of its own, so a per-instance suffix buys nothing, and a ` +
          `'!ref' is looked up verbatim, so nothing can name a computed entry. While one is ` +
          `present the target checks below are switched off for this kind.`,
      );
    });

    // Siblings PLUS the declaring module's own resources, because that is what
    // the runtime resolves at a reference slot: a body's `!ref` is stamped
    // `{kind, name}` with an empty kind for a non-sibling, and Phase-5 injection
    // dispatches by NAME and recovers the kind from the instance it finds — so
    // `client: !ref moduleClient` in a body reaches the module-level client and
    // works. (A step's `invoke:` is a different path that does NOT: see the
    // `resources` note in `validate-template-body`'s own tests.)
    // What a message lists and suggests: the names the author wrote, in
    // every way of deciding the body — never the ones this reading holds.
    const written = (writtenOf?.(m) ?? siblings).filter((name) => !extracted.has(name));
    /** `TEMPLATE_REF_UNKNOWN` for `!ref <target>` written at `quoted` on the
     *  entry named `self`. A target the body declares elsewhere is named as
     *  one, absent where the reference is. */
    const unknownRef = (target: string, path: string, quoted: string, self: unknown): void => {
      const declared = written.includes(target);
      const listed = written.filter((s) => s !== self && s !== target).join(", ") || "(none)";
      const message = declared
        ? `${quoted} names the 'resources:' entry '${target}', which this body declares but not in these ` +
          `configurations, and no resource of this module. Siblings: ${listed}.`
        : `${quoted} names no sibling 'resources:' entry and no resource of this module. Siblings: ${listed}.`;
      for (const { suggestion, held } of bodyReach.unknown(meta?.module, target, siblings, written, !declared)) {
        report(
          "TEMPLATE_REF_UNKNOWN",
          path,
          message + (suggestion ? ` Did you mean '${suggestion}'?` : ""),
          suggestion ? { replacement: suggestion } : undefined,
        );
        bodyReach.placed?.(out[out.length - 1]!, held);
      }
    };

    // --- dispatch slots ---
    for (const slot of DISPATCH_SLOTS) {
      const value = (m as Record<string, unknown>)[slot];
      if (value == null) continue;
      if (!isRefSentinel(value)) {
        deprecate(
          "DEPRECATED_TEMPLATE_DISPATCH_FORM",
          slot,
          `'${slot}:' written as ${describeDispatchValue(value)} is deprecated — ` +
            `write '!ref <entry>', the spelling every other reference uses. ` +
            `Available: ${written.join(", ") || "(none)"}.`,
        );
        continue;
      }
      const target = localRefName(value);
      if (siblings.includes(target)) continue;
      // A dynamic sibling has already been reported, and might be the one
      // meant — a second diagnostic about the same line would be noise.
      if (anyDynamic) continue;
      const listed = written.filter((name) => name !== target);
      const suggestion = nearestName(target, listed);
      report(
        "TEMPLATE_DISPATCH_UNKNOWN",
        slot,
        `'${slot}: !ref ${value.source}' names no entry in 'resources:'. ` +
          `Available: ${listed.join(", ") || "(none)"}.` +
          (suggestion ? ` Did you mean '${suggestion}'?` : ""),
        suggestion ? { replacement: suggestion } : undefined,
      );
    }

    // --- targets: the entries a run starts ---
    const resolveDef: DefResolver = importerDefResolver(registry, aliases);
    const capability = inheritedCapability(m as ResourceDefinition, resolveDef);
    const definingScope = moduleAliasScope(meta, aliases, aliasesByModule);
    const capabilityOf = (kind: string): string | undefined => {
      const target = registry.resolve(definingScope?.resolveKind(kind) ?? kind) ?? registry.resolve(kind);
      return target ? inheritedCapability(target, resolveDef) : undefined;
    };
    for (const problem of templateTargetProblems(m as Record<string, unknown>, capability, nearestName, capabilityOf, written)) {
      report(
        problem.code,
        problem.path,
        problem.message,
        problem.suggestion ? { replacement: problem.suggestion } : undefined,
      );
    }

    // --- reference slots inside each entry ---
    for (const body of templateBodies(m, registry, aliases, scopes)) {
      const kind = body.manifest.kind;
      const entryName = body.manifest.metadata?.name;
      // An extracted entry's name is generated; the diagnostic's anchor already
      // points at the declaration the author wrote.
      const label =
        typeof entryName === "string" && extracted.has(entryName)
          ? `the inline ${kind}`
          : `the ${kind} entry '${entryName ?? body.prefix}'`;
      // A step's dispatch target is resolved at dispatch, outside the reach,
      // so its `!ref` is checked here: a typo would otherwise first fail on the
      // call that reaches it.
      if (body.definition) {
        const kindSchema = registry.effectiveSchemaOf(body.definition) as Record<string, any> | undefined;
        for (const steps of kindSchema ? stepBodiesOf(body.manifest as Record<string, unknown>, kindSchema) : []) {
          forEachStep(steps, kindSchema!, (step, stepPath) => {
            const value = step[steps.invokeField];
            if (!isRefSentinel(value)) return;
            const target = refSentinelTarget(value);
            if (!target || (target.alias && target.alias !== "Self")) return;
            if (anyDynamic) return;
            unknownRef(
              target.name,
              `${body.prefix}.${stepPath}.${steps.invokeField}`,
              `'${stepPath}.${steps.invokeField}: !ref ${value.source}' on ${label}`,
              body.manifest.metadata?.name,
            );
          });
        }
      }

      // Each entry is a resource of its kind, validated as the kernel validates it
      // when the template creates it.
      if (body.definition) {
        const schema = entrySchemaFor(body.definition, registry);
        if (Object.keys(schema).length > 0) {
          const standIns: StandIns = new Map();
          const outcome = registry.validateResourceConfig(
            substituteDecodedCelFields(body.manifest, schema, undefined, {
              standIns,
              external: (ref) => registry.schemaForId(ref),
            }),
            schema,
            standIns,
            ownValuePositions(body.manifest, schema, registry.referenceSites(body.manifest, aliases, aliasesByModule)),
          );
          if (!outcome.finished) {
            out.push({
              severity: DiagnosticSeverity.Error,
              code: SCHEMA_NESTING_EXCEEDED,
              source: SOURCE,
              message: schemaNestingExceededMessage(subject, label, outcome),
              data: { resource: resourceRef, filePath, path: body.prefix },
            });
          }
          for (const issue of outcome.finished ? outcome.issues : []) {
            // The pointer is the entry's own, quoted from where it was written.
            const path = issue.path ? `${body.prefix}.${issue.path}` : body.prefix;
            const quoted = quotingIssue(`${subject}: ${label}: `, issue, path, "", parseKeys(body.prefix).length);
            out.push({
              severity: DiagnosticSeverity.Error,
              code: "SCHEMA_VIOLATION",
              source: SOURCE,
              message: quoted.message,
              data: {
                resource: resourceRef,
                filePath,
                path,
                ...(quoted.quotedPlace ? { quotedPlace: quoted.quotedPlace } : {}),
              },
            });
          }
        }
      }
      const view = {
        ...body.manifest,
        metadata: { ...(body.manifest.metadata ?? {}), module: meta?.module },
      } as ResourceManifest;
      // An expression at or ABOVE a slot leaves no value at the slot, so it is
      // found among the positions leading to one — at every depth of the data.
      // A body is expanded whole at the template's init(), so every position
      // counts; the predicate is what the resource-level half narrows.
      for (const slot of computedRefSlots(
        registry.referencePositions(view, aliases, aliasesByModule, body.manifest),
      )) {
        if (
          slot.tag === "cel" &&
          isBindingForward(slot.source, bindingsAt?.(m, `${body.prefix}.${slot.path}`) ?? [])
        ) {
          continue;
        }
        report(
          "REF_SLOT_COMPUTED",
          `${body.prefix}.${slot.path}`,
          refSlotComputedReason(slot, { at: `on ${label}`, forwardable: true }),
        );
      }
      // An accessor field of the entry holds a `!path` or a literal. An
      // expression reading only `self` is a literal by then: the body is
      // expanded against `self` before the entry is created.
      if (body.definition) {
        const sites = kindCelEvalSites(body.definition, registry, registry.shapeLookup);
        for (const field of accessorFields(body.manifest as Record<string, unknown>, sites)) {
          for (const problem of accessorProblems(field, readsOnlySelf)) {
            report(
              "ACCESSOR_NOT_PLAIN_CHAIN",
              `${body.prefix}.${problem.path}`,
              `On ${label}, ${problem.message}`,
              problem.fix,
            );
          }
        }
      }
      for (const site of registry.referenceSites(view, aliases, aliasesByModule, body.manifest)) {
        if (site.refs.length === 0) continue;
        const value = site.data;
        if (value == null) continue;
        const path = `${body.prefix}.${site.path}`;
        if (isTaggedSentinel(value)) {
          const target = refSentinelTarget(value);
          if (!target) continue;
          const { alias, name: refName } = target;
          if (alias && alias !== "Self") continue;
          unknownRef(refName, path, `'${site.path}: !ref ${value.source}' on ${label}`, body.manifest.metadata?.name);
          // The kind it names, as for a top-level reference: a sibling first,
          // then a resource of the defining module — the kernel's order.
          const sibling = entries.find(
            (entry) =>
              (entry as { metadata?: { name?: unknown } } | undefined)?.metadata?.name === refName &&
              typeof (entry as { kind?: unknown }).kind === "string",
          ) as ResourceManifest | undefined;
          const referents = sibling
            ? [{ manifest: sibling, held: undefined }]
            : target.indexes.length > 0 || siblings.includes(refName) || anyDynamic
              ? []
              : bodyReach.referents(meta?.module, refName);
          for (const { manifest: referent, held } of referents) {
            const kindErrors = referentKindErrors(
              referent,
              value.source,
              [...new Set(site.refs.flatMap((ref) => ref.slot.kinds))],
              registry,
              moduleAliasScope(sibling ? meta : referent.metadata, aliases, aliasesByModule),
              bodyReach.callableSlots,
            );
            if (kindErrors.length === 0) continue;
            report("REFERENCE_KIND_MISMATCH", path, `reference at '${site.path}' on ${label} → ${kindErrors.join("; ")}`);
            if (held !== undefined) bodyReach.placed?.(out[out.length - 1]!, held);
          }
          continue;
        }
        // A value whose branch could not finish validating is `validateReferenceForms`'s.
        if (isValueAtSlot(value, site.refs, registry) !== "refuses") continue;
        if (typeof value === "string") {
          report(
            "INVALID_REFERENCE_FORM",
            path,
            `string reference at '${site.path}' on the ${kind} entry → '${value}' is not ` +
              `supported; write it as '!ref ${value}'`,
            isRefSourceSpelling(value) ? { replacement: value, tag: "ref" } : undefined,
          );
          continue;
        }
        // An object at the slot is an inline declaration (extracted into a
        // sibling entry by now) or a resolved reference; the removed
        // `{ kind, name }` form is refused on the raw body, before extraction,
        // by `validateReferenceForms`.
      }
    }
  }

  return out;
}

/** An entry kind's author-facing schema with `kind` / `metadata` admitted.
 *  Keyed on the registry's memoized schema object, so each kind yields one
 *  object and the registry's compiled validator is reused. */
const entrySchemas = new WeakMap<object, Record<string, any>>();
function entrySchemaFor(
  definition: ResourceDefinition,
  registry: DefinitionRegistry,
): Record<string, any> {
  const author = (registry.effectiveSchemaOf(definition) ?? {}) as Record<string, any>;
  if (author.additionalProperties !== false) return author;
  const cached = entrySchemas.get(author);
  if (cached) return cached;
  const schema = {
    ...author,
    properties: { kind: { type: "string" }, metadata: { type: "object" }, ...author.properties },
  };
  entrySchemas.set(author, schema);
  return schema;
}

function describeDynamic(name: unknown): string {
  if (isTaggedSentinel(name)) return `the expression '${name.source}'`;
  if (typeof name === "string") return `the template '${name}'`;
  return `a ${typeof name}`;
}

function describeDispatchValue(value: unknown): string {
  if (isTaggedSentinel(value)) return `a '!${value.engine}' expression`;
  if (typeof value === "string") return `the string '${value}'`;
  if (value && typeof value === "object" && "name" in value) return "the '{ kind, name }' object form";
  return `a ${typeof value}`;
}

/** Whether `source` is a bare `<binding>.value(.<path>)*` of a binding in
 *  scope — forwarded verbatim, never evaluated. */
export function isBindingForward(source: string, bindings: readonly string[]): boolean {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\.value((?:\.[A-Za-z_$][\w$]*)*)$/.exec(source.trim());
  return !!match && bindings.includes(match[1]!);
}
