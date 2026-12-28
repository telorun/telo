import { appendConcreteKey, joinConcretePath } from "@telorun/sdk";
import { importerDefResolver } from "./extends-resolution.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isEntryOwned } from "./entry-ownership.js";
import { isCompiledValue } from "@telorun/sdk";
import { celExpressionsOf, isTaggedSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { effectiveAuthorSchema, holdsMappingResources, MAPPING_ROOT, mappingPlaceOf, resolveParent, type DefResolver } from "./extends-resolution.js";
import { withDrawnMapping, type MappingBodyScope } from "./mapping-body.js";
import { definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import { nominalKindErrors } from "./reference-kind-check.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededMessage } from "./schema-validation.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";

/** True when a value subtree contains a CEL leaf — either a compiled CEL value
 *  (post-precompile) or the raw `!cel` tagged sentinel the analyzer sees at
 *  `telo check` time (this validator runs on the un-precompiled tree). Such a
 *  value can produce anything at runtime, so its type is not statically
 *  checkable. */
function containsCel(value: unknown): boolean {
  if (isCompiledValue(value)) return true;
  if (isTaggedSentinel(value) && celExpressionsOf(value.engine, value.source).length > 0) return true;
  if (Array.isArray(value)) return value.some(containsCel);
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some(containsCel);
  }
  return false;
}

/** What is wrong with the kind of a declaration a mapping writes inline: it
 *  names none, or — at a slot of the mapping itself — one the slot does not take. */
function drawnKindFindings(m: ResourceManifest, scope: MappingBodyScope, report: (code: string, path: string, message: string) => void): void {
  const [mapped, ...entries] = (m as unknown as { resources: ResourceManifest[] }).resources;
  const drawn = new Map(entries.map((entry) => [mappingPlaceOf(entry)!, entry]));
  const spelling = moduleAliasScope(m.metadata, scope.aliases, scope.aliasesByModule) ?? scope.aliases;
  const known = (entry: ResourceManifest) => definitionInScope(scope.defs, entry.kind, m.metadata, scope.aliases, scope.aliasesByModule) !== undefined;
  for (const [path, entry] of drawn) {
    if (!known(entry)) report("UNDEFINED_KIND", `${path}.kind`, `at '${path}': No Telo.Definition found for kind '${entry.kind}'.`);
  }
  for (const site of scope.defs.referenceSites(mapped!, scope.aliases, scope.aliasesByModule)) {
    const path = joinConcretePath(MAPPING_ROOT, site.path);
    const entry = drawn.get(path);
    if (!entry || site.refs.length === 0 || !known(entry)) continue;
    const kinds = [...new Set(site.refs.flatMap((ref) => ref.slot.kinds))];
    for (const error of nominalKindErrors(entry, kinds, scope.defs, spelling)) report("REFERENCE_KIND_MISMATCH", path, `at '${path}' → ${error}`);
  }
}

/**
 * Phase 3c — Static validation of a definition's `base:` construction mapping
 * against the parent kind's config schema. The kernel evaluates `base:` and
 * passes the result to the inherited controller's `create()`, which validates it
 * at boot; this mirrors that check statically so an omitted required field or a
 * wrong literal type surfaces at `telo check`, not first boot.
 *
 * Diagnostics:
 *  - BASE_MISSING_REQUIRED: `base:` omits a field the parent schema requires.
 *  - BASE_UNKNOWN_FIELD: `base:` sets a field the parent schema (with
 *    `additionalProperties: false`) does not declare.
 *  - BASE_SCHEMA_MISMATCH: a CEL-free `base:` value violates the parent field's
 *    schema (wrong type / constraint). CEL-bearing values are skipped — their
 *    runtime value is unknown — but still count as present for required checks.
 *  - UNDEFINED_KIND / REFERENCE_KIND_MISMATCH: a declaration `base:` writes
 *    inline is of no kind, or of one its slot does not take. What such a
 *    declaration holds is judged as a template body entry's is
 *    (`normalize-inline-resources.ts`).
 */
export function validateBaseMapping(
  manifests: ResourceManifest[],
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: ReadonlySet<string>,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  const resolveDef: DefResolver = importerDefResolver(registry, aliases);
  const scope: MappingBodyScope = { defs: registry, aliases, aliasesByModule };

  for (const written of manifests) {
    if (written.kind !== "Telo.Definition") continue;
    const m = withDrawnMapping(written as unknown as ResourceDefinition, scope) as unknown as ResourceManifest;
    const base = (m as { base?: unknown }).base;
    if (!base || typeof base !== "object" || Array.isArray(base)) continue;
    const name = m.metadata?.name as string | undefined;
    if (!name) continue;
    if (!isEntryOwned(m, rootModules)) continue;

    const parent = resolveParent(m as unknown as ResourceDefinition, resolveDef);
    // Missing / unresolved `extends` is already reported by validateExtends.
    if (!parent) continue;
    const parentSchema = effectiveAuthorSchema(parent, resolveDef);
    if (!parentSchema || typeof parentSchema !== "object") continue;

    const filePath = (m.metadata as { source?: string } | undefined)?.source;
    const resource = { kind: m.kind, name };
    const label = `${printedKindOf(m)}/${name}`;
    checkObject(base as Record<string, unknown>, parentSchema, "base", [], {
      diagnostics,
      registry,
      label,
      resource,
      filePath,
      document: parentSchema,
    });
    if (holdsMappingResources(m as unknown as ResourceDefinition)) {
      drawnKindFindings(m, scope, (code, path, message) =>
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          code,
          source: SOURCE,
          message: `${label}: the declaration ${message}`,
          data: { resource, filePath, path },
        }),
      );
    }
  }

  return diagnostics;
}

interface CheckCtx {
  diagnostics: AnalysisDiagnostic[];
  registry: DefinitionRegistry;
  label: string;
  resource: { kind: string; name: string };
  filePath: string | undefined;
  /** The parent's schema: every field is validated where it sits in it, so a
   *  `#` reference names the parent's root. */
  document: Record<string, any>;
}

/** Keys the inherited controller supplies itself when it builds the parent
 *  manifest (`{ kind, metadata, ...base }`), so `base:` neither has to set them
 *  nor may. Without this exclusion a parent whose schema lists `metadata` in
 *  `required` — a scripting kind does, the most natural parent for a remapping child —
 *  is unusable: omitting it is BASE_MISSING_REQUIRED and setting it is
 *  BASE_UNKNOWN_FIELD, since `metadata` is required but never a declared
 *  property. Only at the top level; a nested `metadata` field is the parent's
 *  own and is checked normally. */
const CONTROLLER_SUPPLIED_KEYS = new Set(["kind", "metadata"]);

function checkObject(
  value: Record<string, unknown>,
  schema: Record<string, any>,
  path: string,
  /** Where `schema` sits in the parent's schema. */
  at: readonly string[],
  ctx: CheckCtx,
): void {
  const properties = (schema.properties ?? {}) as Record<string, Record<string, any>>;
  const isRoot = path === "base";
  const required = (Array.isArray(schema.required) ? (schema.required as string[]) : []).filter(
    (name) => !(isRoot && CONTROLLER_SUPPLIED_KEYS.has(name)),
  );
  const additionalFalse = schema.additionalProperties === false;

  for (const req of required) {
    if (!(req in value)) {
      ctx.diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: "BASE_MISSING_REQUIRED",
        source: SOURCE,
        message: `${ctx.label}: '${path}' does not set required parent field '${req}'.`,
        data: { resource: ctx.resource, filePath: ctx.filePath, path },
      });
    }
  }

  for (const [key, fieldValue] of Object.entries(value)) {
    const fieldPath = appendConcreteKey(path, key);
    const propSchema = properties[key];
    if (!propSchema) {
      if (additionalFalse) {
        ctx.diagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "BASE_UNKNOWN_FIELD",
          source: SOURCE,
          message: `${ctx.label}: '${fieldPath}' is not a field of the parent kind's schema.`,
          data: { resource: ctx.resource, filePath: ctx.filePath, path: fieldPath },
        });
      }
      continue;
    }
    // A CEL-bearing value produces its shape at runtime — not statically
    // checkable. Recurse into a partially-CEL nested object so its literal
    // sub-fields still get validated; fully-literal values validate directly.
    if (containsCel(fieldValue)) {
      if (
        fieldValue &&
        typeof fieldValue === "object" &&
        !Array.isArray(fieldValue) &&
        !isCompiledValue(fieldValue) &&
        propSchema.type === "object" &&
        propSchema.properties
      ) {
        checkObject(fieldValue as Record<string, unknown>, propSchema, fieldPath, [...at, "properties", key], ctx);
      }
      continue;
    }
    const outcome = ctx.registry.validateAtPointer(fieldValue, ctx.document, [...at, "properties", key]);
    if (!outcome.finished) {
      ctx.diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: SCHEMA_NESTING_EXCEEDED,
        source: SOURCE,
        message: schemaNestingExceededMessage(ctx.label, `'${fieldPath}'`, outcome),
        data: { resource: ctx.resource, filePath: ctx.filePath, path: fieldPath },
      });
      continue;
    }
    // Two keywords refusing one place alike (a `type` beside the `$ref` reaching
    // another `type`) are one mismatch.
    for (const issue of new Set(outcome.issues)) {
      ctx.diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: "BASE_SCHEMA_MISMATCH",
        source: SOURCE,
        message: `${ctx.label}: '${fieldPath}' does not match the parent field's schema: ${issue}`,
        data: { resource: ctx.resource, filePath: ctx.filePath, path: fieldPath },
      });
    }
  }
}
