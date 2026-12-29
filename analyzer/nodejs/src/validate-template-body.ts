import { joinConcretePath } from "@telorun/sdk";
import { importerDefResolver, MAPPING_ROOT, mappingPlaceOf } from "./extends-resolution.js";
import { localRefName } from "./ref-sentinel-target.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededMessage } from "./schema-validation.js";
import { isEntryOwned } from "./entry-ownership.js";
import { nearestName } from "./nearest-name.js";
import { describeValue, KIND_AS_TEXT, scopeEntryKindProblem, writesNonTextKind } from "./document-kind-refusal.js";
import { visitManifest } from "./manifest-visitor.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { definitionKind, effectiveContractField, kindRole, type DefResolver } from "./extends-resolution.js";
import { templateTargetProblems } from "./template-targets.js";
import { bodyTargetProblem } from "./template-dispatch-role.js";
import { isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { accessorFields, accessorProblems, readsOnlySelf } from "./accessor-binding.js";
import { kindCelEvalSites } from "./eval-paths.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionLookup, DefinitionRegistry } from "./definition-registry.js";
import type { OwnValuePositions } from "./value-depth.js";
import type { SchemaIssue } from "./schema-error-report.js";
import type { ValidationUnfinished } from "./schema-validation.js";
import { isRefSourceSpelling } from "./ref-sentinel-target.js";
import { ownValuePositions } from "./own-value-positions.js";
import { quotingIssue } from "./quoted-place.js";
import { parseKeys } from "./template-expansion.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import {
  DiagnosticSeverity,
  DiagnosticTag,
  type AnalysisDiagnostic,
  type DiagnosticFix,
} from "./types.js";
import { printedKindOf } from "./kind-spelling.js";
import { isGeneratedDeclaration } from "./generated-name.js";

const SOURCE = "telo-analyzer";

/** The four slots a `Telo.Definition` names its dispatch target in. Each takes
 *  the kinds its definition's role lists for it in `dispatchTargets`
 *  (`bodyTargetProblem`). */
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
 *  - every `resources:` entry is named by a LITERAL (`DEPRECATED_TEMPLATE_ENTRY_NAME`).
 *    Each instance of a template owns its children in a child context of its
 *    own, so a per-instance suffix (`self.metadata.name + '-query'`) buys nothing — and a
 *    `!ref` is looked up verbatim, so a CEL-named sibling is one nothing can name;
 *  - a dispatch slot is `!ref <entry>` naming an entry
 *    (`TEMPLATE_DISPATCH_UNKNOWN`); the legacy spellings are deprecated rather
 *    than refused, since published artifacts carry them; the target's kind is
 *    one the definition's role lists for the slot (`REFERENCE_KIND_MISMATCH`).
 *
 * A reference INSIDE an entry — at a reference slot of the entry's kind, a
 * step's `invoke:`, an expression at or above a slot — is judged by the
 * generic relation readers, the entry a subject inside its definition
 * ({@link templateRefUnknownMessage} and its siblings below phrase what they
 * find). What
 * an entry's kind's schema says of the entry itself — its schema and its
 * accessor fields — is the `templateEntries` relation reader's
 * ({@link templateEntryChecks}), judged inside a key, since that schema may
 * reach a named shape some configuration varies.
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
  /** The entries a definition's body declares as written — every way of
   *  deciding it — which its messages list; by default those it holds. */
  writtenOf?: (definition: ResourceManifest) => readonly string[] | undefined,
  /** The definitions judged; by default the entry's own. */
  reads?: (definition: ResourceManifest) => boolean,
): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];

  for (const m of manifests) {
    if (m.kind !== "Telo.Definition") continue;
    const meta = m.metadata as { name?: string; module?: string; source?: string } | undefined;
    const name = meta?.name;
    if (!name) continue;
    if (reads ? !reads(m) : !isEntryOwned(m, rootModules)) continue;

    const bodies = (m as Record<string, unknown>).resources;
    const resourceRef = { kind: m.kind, name };
    const filePath = meta?.source;
    const label = `${printedKindOf(m)}/${name}`;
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
    // Entries extraction named: the slot each came from now names it as
    // `{ kind, name }`, which the author never wrote.
    const extracted = new Set(
      entries
        .filter((entry) => !!entry && typeof entry === "object" && isGeneratedDeclaration(entry as { metadata?: unknown }))
        .map((entry) => (entry as { metadata: { name: string } }).metadata.name),
    );
    const siblings: string[] = [];
    let anyDynamic = false;
    entries.forEach((entry, i) => {
      if (writesNonTextKind(entry)) {
        report(
          "SCHEMA_VIOLATION",
          `resources[${i}].kind`,
          `${KIND_AS_TEXT}; the 'resources:' entry's kind is ${describeValue(entry.kind)}, so no template instance can create it.`,
        );
      } else if (entry && typeof entry === "object" && typeof (entry as { kind?: unknown }).kind === "string") {
        const written = entry as ResourceManifest;
        const label = templateEntryLabel(written, `resources[${i}]`);
        visitManifest(
          [{ ...written, metadata: { ...(written.metadata ?? {}), module: meta?.module } } as ResourceManifest],
          registry,
          {
            onScope: (e) => {
              for (const { path, kind } of e.scopeKindEntries) {
                report("SCHEMA_VIOLATION", `resources[${i}].${path}.kind`, `at '${path}.kind' on ${label}, ${scopeEntryKindProblem(kind)}`);
              }
            },
          },
          { aliases, aliasesByModule },
        );
      }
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

    // What a message lists and suggests: the names the author wrote, in
    // every way of deciding the body — never the ones this reading holds.
    const written = (writtenOf?.(m) ?? siblings).filter((name) => !extracted.has(name));

    const resolveDef: DefResolver = importerDefResolver(registry, aliases);
    const definingScope = moduleAliasScope(meta, aliases, aliasesByModule);
    const definitionOf = (kind: string): ResourceDefinition | undefined =>
      registry.resolve(definingScope?.resolveKind(kind) ?? kind) ?? registry.resolve(kind);
    const roleOf = (kind: string): string | undefined => {
      const target = definitionOf(kind);
      return target ? kindRole(target, resolveDef) : undefined;
    };
    const definition = m as unknown as ResourceDefinition;
    const definingRole =
      registry.effectiveKindOf(registry.resolve(definitionKind(definition)!))?.role ??
      kindRole(definition, resolveDef);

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
      if (siblings.includes(target)) {
        const entry = entries.find((e) => (e as { metadata?: { name?: unknown } })?.metadata?.name === target) as
          | { kind?: unknown }
          | undefined;
        const kind = typeof entry?.kind === "string" ? entry.kind : undefined;
        const role = kind ? roleOf(kind) : undefined;
        const targetDefinition = kind ? definitionOf(kind) : undefined;
        const problem = bodyTargetProblem(
          slot,
          value.source,
          definingRole,
          role,
          targetDefinition !== undefined && effectiveContractField(targetDefinition, resolveDef, "outputType") != null,
        );
        if (problem) report("REFERENCE_KIND_MISMATCH", slot, problem);
        continue;
      }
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
    for (const problem of templateTargetProblems(m as Record<string, unknown>, nearestName, roleOf, written, definingRole)) {
      report(
        problem.code,
        problem.path,
        problem.message,
        problem.suggestion ? { replacement: problem.suggestion } : undefined,
      );
    }
  }

  return out;
}

/** How a message names the body entry `entry`, written at `prefix`: an
 *  extracted one by its kind, its name being generated, and what a `base:`
 *  mapping builds by the mapping. */
export function templateEntryLabel(entry: ResourceManifest, prefix: string): string {
  if (mappingPlaceOf(entry) === MAPPING_ROOT) return "the `base:` mapping";
  const metadata = entry.metadata as { name?: unknown } | undefined;
  return typeof metadata?.name === "string" && isGeneratedDeclaration(entry)
    ? `the inline ${printedKindOf(entry)}`
    : `the ${printedKindOf(entry)} entry '${(metadata?.name as string | undefined) ?? prefix}'`;
}

/**
 * `TEMPLATE_REF_UNKNOWN`'s text for `!ref <target>`, quoted as `quoted`, on the
 * entry named `self` of a body whose entries are `written` — every way of
 * deciding it. A target the body declares elsewhere is named as one, absent
 * where the reference is, and is offered no suggestion.
 */
export function templateRefUnknownMessage(
  quoted: string,
  target: string,
  written: readonly string[],
  self: unknown,
): { readonly message: string; readonly suggests: boolean } {
  const declared = written.includes(target);
  const listed = written.filter((s) => s !== self && s !== target).join(", ") || "(none)";
  return {
    message: declared
      ? `${quoted} names the 'resources:' entry '${target}', which this body declares but not in these ` +
        `configurations, and no resource of this module. Siblings: ${listed}.`
      : `${quoted} names no sibling 'resources:' entry and no resource of this module. Siblings: ${listed}.`,
    suggests: !declared,
  };
}

/** `REFERENCE_KIND_MISMATCH`'s text at a body entry's slot written at `path`
 *  of the entry `label` names. */
export function bodyReferenceKindMessage(path: string, label: string, errors: readonly string[]): string {
  return `reference at '${path}' on ${label} → ${errors.join("; ")}`;
}

/** `INVALID_REFERENCE_FORM`'s text for the string `value` at a body entry's
 *  slot written at `path`, on an entry of `kind`. */
export function bodyStringReferenceMessage(path: string, kind: string, value: string): string {
  return `string reference at '${path}' on the ${kind} entry → '${value}' is not supported; write it as '!ref ${value}'`;
}

/** The repair a string at a reference slot offers: the same text as a `!ref`. */
export function stringReferenceFix(value: string): DiagnosticFix | undefined {
  return isRefSourceSpelling(value) ? { replacement: value, tag: "ref" } : undefined;
}

/** What a body entry's own kind holds it to: the schema the kernel validates
 *  it against when the template creates it, its own values beside. */
export interface TemplateEntryValidation {
  readonly schema: Record<string, any>;
  readonly ownValues: OwnValuePositions;
}

/**
 * What the kind of the body entry `entry`, written at `prefix` of the
 * definition labelled `subject`, says of it: the validation it is held to, how
 * that validation's outcome is phrased, and the problems of its accessor
 * fields — an expression reading only `self` being a literal there, the body
 * expanded against `self` before the entry is created.
 */
export function templateEntryChecks(
  subject: string,
  entry: ResourceManifest,
  prefix: string,
  definition: ResourceDefinition,
  registry: DefinitionLookup,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): {
  readonly validation: TemplateEntryValidation | undefined;
  phrase(outcome: { readonly unfinished: ValidationUnfinished } | { readonly issues: readonly SchemaIssue[] }): EntryFinding[];
  readonly accessors: readonly EntryFinding[];
} {
  const label = templateEntryLabel(entry, prefix);
  const schema = entrySchemaFor(definition, registry);
  const validation =
    Object.keys(schema).length > 0
      ? { schema, ownValues: ownValuePositions(entry, schema, registry.referenceSites(entry, aliases, aliasesByModule)) }
      : undefined;
  const sites = kindCelEvalSites(definition, registry, registry.shapeLookup);
  const accessors: EntryFinding[] = [];
  for (const field of accessorFields(entry as Record<string, unknown>, sites)) {
    for (const problem of accessorProblems(field, readsOnlySelf)) {
      accessors.push({
        code: "ACCESSOR_NOT_PLAIN_CHAIN",
        path: joinConcretePath(prefix, problem.path),
        message: `${subject}: On ${label}, ${problem.message}`,
        ...(problem.fix ? { fix: problem.fix } : {}),
      });
    }
  }
  return {
    validation,
    phrase: (outcome) => {
      if ("unfinished" in outcome) {
        return [{ code: SCHEMA_NESTING_EXCEEDED, path: prefix, message: schemaNestingExceededMessage(subject, label, outcome.unfinished) }];
      }
      return outcome.issues.map((issue) => {
        // The pointer is the entry's own, quoted from where it was written.
        const path = joinConcretePath(prefix, issue.path);
        const quoted = quotingIssue(`${subject}: ${label}: `, issue, path, "", parseKeys(prefix).length);
        return { code: "SCHEMA_VIOLATION", path, message: quoted.message, ...(quoted.quotedPlace ? { quotedPlace: quoted.quotedPlace } : {}) };
      });
    },
    accessors,
  };
}

/** One finding about a body entry, at its place in the definition. */
export interface EntryFinding {
  readonly code: string;
  readonly path: string;
  readonly message: string;
  readonly fix?: DiagnosticFix;
  readonly quotedPlace?: ReturnType<typeof quotingIssue>["quotedPlace"];
}

/** An entry kind's author-facing schema with `kind` / `metadata` admitted.
 *  Keyed on the registry's memoized schema object, so each kind yields one
 *  object and the registry's compiled validator is reused. */
const entrySchemas = new WeakMap<object, Record<string, any>>();
function entrySchemaFor(
  definition: ResourceDefinition,
  registry: DefinitionLookup,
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
