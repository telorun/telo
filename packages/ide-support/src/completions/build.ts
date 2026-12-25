import {
  parseToAst,
  type AnalysisRegistry,
  type AstDocument,
  type AstMap,
  type ManifestAnalysis,
  type RefSlot,
} from "@telorun/analyzer";
import type { CompletionResult, IdeEnvironmentAdapter } from "../types.js";
import type { ReplaceRange } from "./detect-context.js";
import { callInputsAt } from "./call-inputs.js";
import { celCompletions } from "./cel-completions.js";
import { docIdentity } from "../doc-identity.js";
import { resolvesAt, writtenDeclarations } from "../written-declarations.js";
import { detectContext, lookupRefSlot, navigateSchema } from "./detect-context.js";
import { familyIndexCompletions } from "./family-index.js";
import { importSourceCompletions } from "./import-source.js";
import { moduleFileCompletions, moduleFileEntry, narrowedNames } from "./module-file-completions.js";
import { nativeNameCompletions } from "./native-name-completions.js";
import { newDeclarationEdit, startsDeclaration } from "./new-declaration-edits.js";
import { describeKnownValue, knownValuesOf } from "./known-value-offers.js";
import { valueTagCompletions } from "./value-tag-completions.js";
import { propKeyCompletions } from "./prop-keys.js";

interface ResourceRecord {
  kind: string;
  name: string;
}

/** The declarations of the file a reference at the cursor may name: its
 *  documents, and those written inside one where their names resolve there. A
 *  declaration missing its `kind` or its name is skipped; the analyzer remains
 *  the source of truth. */
function extractInFileResources(
  docs: AstDocument[],
  at: { docIndex: number; offset: number },
  analysis: ManifestAnalysis | undefined,
): ResourceRecord[] {
  return docs.flatMap((doc, i) =>
    writtenDeclarations(doc, (kind) => analysis?.scopeFieldsOf(kind) ?? []).flatMap((declaration) =>
      declaration.kind && declaration.name && resolvesAt(declaration, i === at.docIndex ? at.offset : -1)
        ? [{ kind: declaration.kind, name: declaration.name }]
        : [],
    ),
  );
}

/** Returns the resource records whose kind satisfies the slot. When the
 *  slot has a registry-resolvable `x-telo-ref` constraint, results are
 *  filtered to that abstract's implementations; otherwise (or when the
 *  user already typed a sibling `kind:`) they're filtered by an exact
 *  kind match. Falls back to listing every in-file resource so the
 *  user still sees something rather than nothing when the registry
 *  doesn't recognize the kind yet. */
function refNameCompletions(
  docs: AstDocument[],
  at: { docIndex: number; offset: number },
  refKind: string | undefined,
  slot: RefSlot | undefined,
  registry: AnalysisRegistry | undefined,
  analysis: ManifestAnalysis | undefined,
  replaceRange: ReplaceRange,
): CompletionResult[] {
  const resources = extractInFileResources(docs, at, analysis);
  const refConstraints = slot?.kinds ?? [];
  let acceptable: Set<string> | undefined;

  if (refKind) {
    acceptable = new Set([refKind]);
  } else if (refConstraints.length > 0 && registry) {
    // Union across the slot's accepted kinds: a resource satisfying any one of
    // them fills the slot. A constraint the registry can't resolve contributes
    // nothing rather than narrowing to the ones it could.
    const resolved = refConstraints.map((c) => registry.userFacingKindsForRef(c));
    if (resolved.some(Boolean)) {
      acceptable = new Set(resolved.flatMap((kinds) => kinds ?? []));
    }
  }

  const seen = new Set<string>();
  const out: CompletionResult[] = [];
  for (const r of resources) {
    if (acceptable && !acceptable.has(r.kind)) continue;
    // A target `telo check` refuses for what it returns is not a candidate. The
    // analysis resolves the instance's own contract; without one the kind's
    // decides.
    if (slot && outputRefused(slot, r, registry, analysis)) continue;
    if (seen.has(r.name)) continue;
    seen.add(r.name);
    out.push({
      label: r.name,
      kind: "value",
      detail: r.kind,
      // Replace the whole existing value so names with `.`, `-`, or `/` (legal
      // in resource names) overwrite cleanly instead of the trailing word.
      replaceRange,
    });
  }
  return out;
}

function outputRefused(
  slot: RefSlot,
  candidate: { kind: string; name?: string },
  registry: AnalysisRegistry | undefined,
  analysis: ManifestAnalysis | undefined,
): boolean {
  if (!slot.outputType) return false;
  const refusal = analysis
    ? analysis.outputRefusal(slot, { kind: candidate.kind, name: candidate.name })
    : (registry?.outputRefusal(slot, { kind: candidate.kind }) ?? []);
  return refusal.length > 0;
}

/** Resolve the kinds that satisfy the `x-telo-ref` slot at `parentDocKind` +
 *  `parentYamlPath`. Returns `undefined` (caller falls back to the full list)
 *  when there's no constraint, the path doesn't resolve, or the ref can't
 *  be resolved through the registry. */
function refConstrainedKinds(
  registry: AnalysisRegistry,
  parentDocKind: string,
  parentYamlPath: string[],
): string[] | undefined {
  const kindSchema = registry.effectiveKind(parentDocKind)?.schema;
  if (!kindSchema) return undefined;
  const slot = lookupRefSlot(
    kindSchema,
    parentYamlPath,
    (from) => registry.resolveSchemaFrom(from, parentDocKind),
  );
  if (!slot || slot.kinds.length === 0) return undefined;
  const resolved = slot.kinds.map((c) => registry.userFacingKindsForRef(c));
  if (!resolved.some(Boolean)) return undefined;
  // An inline declaration of a kind whose output the slot refuses would be
  // refused by `telo check` the moment it is written.
  return [...new Set(resolved.flatMap((kinds) => kinds ?? []))].filter(
    (kind) => !outputRefused(slot, { kind }, registry, undefined),
  );
}

/** Whether the map at `yamlPath` of a `docKind` document is a declaration: a
 *  top-level document, or the inline declaration a reference slot takes. Any
 *  other nested `kind:` key (a resource input, an annotation) is not. */
function isDeclarationSite(registry: AnalysisRegistry, docKind: string | undefined, yamlPath: string[] | undefined): boolean {
  if (!yamlPath || yamlPath.length === 0) return true;
  const schema = docKind ? registry.effectiveKind(docKind)?.schema : undefined;
  return !!schema && !!lookupRefSlot(schema, yamlPath, (from) => registry.resolveSchemaFrom(from, docKind!));
}

/** The kinds a `kind:` value may name. On a declaration with nothing written
 *  beyond its `kind` and `metadata`, each also writes what a new declaration
 *  of that kind is written with. */
function kindCompletions(
  registry: AnalysisRegistry | undefined,
  docKind: string | undefined,
  yamlPath: string[] | undefined,
  replaceRange: ReplaceRange,
  text: string,
  container: AstMap | undefined,
): CompletionResult[] {
  let kinds: Iterable<string>;
  if (registry && docKind && yamlPath && yamlPath.length > 0) {
    const filtered = refConstrainedKinds(registry, docKind, yamlPath);
    kinds = filtered ?? registry.validUserFacingKinds();
  } else if (registry) {
    kinds = registry.validUserFacingKinds();
  } else {
    kinds = ["Telo.Application", "Telo.Library", "Telo.Definition"];
  }
  const scaffolds =
    !!registry && !!container && startsDeclaration(text, container) && isDeclarationSite(registry, docKind, yamlPath);
  const seen = new Set<string>();
  const results: CompletionResult[] = [];
  for (const kind of kinds) {
    if (seen.has(kind)) continue;
    seen.add(kind);
    const members = scaffolds ? registry!.newDeclaration(kind) : undefined;
    let edit = members ? newDeclarationEdit(text, container!, members) : undefined;
    // With no line after the declaration the members land at the end of the
    // kind's own range, which an additional edit must not touch: write them with it.
    // A host re-indents the continuation lines of inserted text by the leading
    // whitespace of the line it lands on, so the members are indented relative to it.
    let merged = !!edit && edit.range.start.line <= replaceRange.end.line;
    // Something after the kind on its line (a comment) would end up after the members.
    if (merged && (text.split("\n")[replaceRange.end.line] ?? "").slice(replaceRange.end.character).trim() !== "") {
      edit = undefined;
      merged = false;
    }
    if (merged) {
      const leading = /^[ \t]*/.exec(text.split("\n")[replaceRange.start.line] ?? "")![0].length;
      edit = newDeclarationEdit(text, container!, members!, leading);
    }
    // Replace the whole existing kind scalar so a pick of `Sql.Connection`
    // over `Sql.Co|nnection` leaves no `nnection` suffix and no `Sql.` prefix
    // duplication (VS Code's default word range stops at the last `.`).
    results.push({
      label: kind,
      kind: "class",
      detail: "Telo resource kind",
      replaceRange,
      ...(merged ? { insertText: kind + edit!.newText, filterText: kind } : {}),
      ...(edit && !merged ? { additionalEdits: [edit] } : {}),
    });
  }
  return results;
}

/**
 * The values a field's schema says it may take.
 *
 * `enum` is closed and `examples` open — the same distinction `propertyNames`
 * carries for a map's keys, one level down. Nothing is offered when the schema
 * declares neither, which is most slots.
 */
function valueSuggestions(
  registry: AnalysisRegistry | undefined,
  analysis: ManifestAnalysis | undefined,
  docKind: string,
  resource: { kind?: string; name?: string },
  yamlPath: string[],
  concreteKeys: (string | number)[],
  replaceRange: ReplaceRange,
): CompletionResult[] {
  const kindSchema = registry?.effectiveKind(docKind)?.schema;
  const field =
    registry && kindSchema && yamlPath.length > 0
      ? navigateSchema(kindSchema, yamlPath, (from) => registry.resolveSchemaFrom(from, docKind))
      : undefined;
  const closed = Array.isArray(field?.enum) ? (field!.enum as unknown[]) : undefined;
  const values = closed ?? (Array.isArray(field?.examples) ? (field!.examples as unknown[]) : []);
  const out: CompletionResult[] = values
    .filter((v) => v !== null && typeof v !== "object")
    .map((value) => ({
      label: String(value),
      kind: "enumMember" as const,
      detail: closed ? "allowed value" : "known value",
      // Whole-value replacement, so picking over a partially typed value leaves
      // no suffix — the rule every other value completion here follows.
      replaceRange,
    }));
  // The analyzer's known values: open like `examples`, since a computed value
  // stays legal. A value the schema already lists is not offered twice.
  const listed = new Set(out.map((o) => o.label));
  for (const known of knownValuesOf(analysis, resource.kind, resource.name, concreteKeys)) {
    if (listed.has(known.value)) continue;
    listed.add(known.value);
    out.push({
      label: known.value,
      kind: "enumMember",
      detail: "known value",
      documentation: describeKnownValue(known.description),
      replaceRange,
    });
  }
  return out;
}

export async function buildCompletions(
  text: string,
  line: number,
  character: number,
  registry: AnalysisRegistry | undefined,
  adapter?: IdeEnvironmentAdapter,
  docs?: AstDocument[],
  /** The host's analysis of the manifests it loaded. Required for anything
   *  that has to resolve against the manifest SET — CEL completion, and a
   *  target's declared inputs. */
  analysis?: ManifestAnalysis,
): Promise<CompletionResult[]> {
  // Reuse the host's already-parsed AST when it matches the current buffer;
  // otherwise parse once here (Part 1 stands alone). Both `detectContext` and
  // ref-name in-file resource extraction share this single parse.
  const astDocs = docs ?? parseToAst(text);
  const family = familyIndexCompletions(text, line, character, astDocs);
  if (family) return family;
  const ctx = detectContext(text, line, character, astDocs);
  if (!ctx) return [];
  if (ctx.type === "kind") {
    return kindCompletions(registry, ctx.docKind, ctx.yamlPath, ctx.replaceRange, text, ctx.container);
  }
  if (ctx.type === "value-tag") return valueTagCompletions(ctx, registry);
  if (ctx.type === "module-file") {
    if (ctx.names === "native-entry") {
      return nativeNameCompletions(ctx.prefix, moduleFileEntry(ctx, registry), ctx.replaceRange, astDocs, analysis);
    }
    return moduleFileCompletions(
      narrowedNames(ctx.names, moduleFileEntry(ctx, registry)),
      ctx.prefix,
      ctx.replaceRange,
      adapter,
    );
  }
  if (ctx.type === "value-suggestions") {
    return valueSuggestions(
      registry,
      analysis,
      ctx.docKind,
      docIdentity(astDocs[ctx.docIndex]),
      ctx.yamlPath,
      ctx.concreteKeys,
      ctx.replaceRange,
    );
  }
  if (ctx.type === "cel") {
    return celCompletions(
      text,
      ctx.segment,
      ctx.offset,
      ctx.concretePath,
      docIdentity(astDocs[ctx.docIndex]),
      analysis?.celScope,
    );
  }
  if (ctx.type === "ref-name") {
    const kindSchema = registry?.effectiveKind(ctx.docKind)?.schema;
    const slot =
      registry && kindSchema
        ? lookupRefSlot(kindSchema, ctx.yamlPath, (from) =>
            registry.resolveSchemaFrom(from, ctx.docKind),
          )
        : undefined;
    return refNameCompletions(astDocs, ctx, ctx.refKind, slot, registry, analysis, ctx.replaceRange);
  }
  if (ctx.type === "field-value") {
    if (ctx.field === "import-source") {
      return importSourceCompletions(ctx.prefix, ctx.replaceRange, adapter);
    }
    return [];
  }
  // A slot that IS an enclosing call's argument map completes from the target's
  // declared inputs rather than from its own (open) schema.
  return propKeyCompletions(
    ctx.docKind,
    ctx.yamlPath,
    ctx.existingKeys,
    registry,
    callInputsAt(
      registry,
      analysis,
      docIdentity(astDocs[ctx.docIndex]).kind ?? ctx.docKind,
      docIdentity(astDocs[ctx.docIndex]).name,
      ctx.concretePath,
    ),
  );
}
