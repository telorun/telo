/**
 * The diagnostics of the `x-telo-type` and `x-telo-schema-projection-from`
 * annotations a declaration writes, which a plain analysis reports with the
 * declaration and a keyed one once per key of its own region, and the diagnostics of a
 * kind's reference constraints (`x-telo-ref` and its siblings) and reference-slot declarations.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { DefinitionRegistry } from "./definition-registry.js";
import { loadedLibraryDocument } from "./module-documents.js";
import type { RefConstraintIssue } from "./resolve-schema-ref-kinds.js";
import type { RefSlotIssue } from "./validate-ref-slots.js";
import { removedKindReason, undeclaredKindMessage } from "./undeclared-kind.js";
import { DiagnosticSeverity, type AnalysisDiagnostic, type AnalysisOptions } from "./types.js";
import type { SchemaProjectionIssue } from "./validate-schema-projection.js";
import { validateSchemaProjection } from "./validate-schema-projection.js";
import { validateValueTypeSlots, type ValueTypeSlotIssue } from "./validate-value-type-slots.js";

const SOURCE = "telo-analyzer";

export function valueTypeSlotDiagnostic(issue: ValueTypeSlotIssue): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: issue.code,
    source: SOURCE,
    message: issue.message,
    data: {
      resource: { kind: issue.manifest.kind, name: issue.manifest.metadata?.name as string },
      filePath: (issue.manifest.metadata as { source?: string } | undefined)?.source,
      path: issue.path,
      ...(issue.fix ? { fix: issue.fix } : {}),
    },
  };
}

export function schemaProjectionDiagnostic(issue: SchemaProjectionIssue): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: issue.code,
    source: SOURCE,
    message: issue.message,
    data: {
      resource: { kind: issue.manifest.kind, name: issue.manifest.metadata?.name as string },
      filePath: (issue.manifest.metadata as { source?: string } | undefined)?.source,
      path: issue.path,
    },
  };
}

/** Every `x-telo-type` and projection finding of one declaration. */
export function schemaAnnotationFindings(declaration: ResourceManifest): AnalysisDiagnostic[] {
  return [
    ...validateValueTypeSlots(declaration).map(valueTypeSlotDiagnostic),
    ...validateSchemaProjection(declaration).map(schemaProjectionDiagnostic),
  ];
}

/** `value` copied through its arrays and plain objects, anything else kept: what a
 *  reader that canonicalizes in place may be given without touching the original. */
export function copiedPlain<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copiedPlain) as T;
  if (value === null || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, copiedPlain(member)])) as T;
}

/** A reference constraint a kind's schema writes that names no kind, as a diagnostic. */
export function refConstraintDiagnostic(
  issue: RefConstraintIssue,
  defs: DefinitionRegistry,
  moduleDocuments: NonNullable<AnalysisOptions["moduleDocuments"]>,
): AnalysisDiagnostic | undefined {
  // An `unknown` prefix is also what an ALREADY-CANONICAL value looks like
  // (`acme.Store` names a module, not an alias). Now that every kind is
  // registered, the registry separates the two — anything it resolves was
  // canonical, anything it doesn't names nothing at all.
  if (issue.reason === "unknown" && defs.resolve(issue.ref)) return undefined;
  const resource = {
    kind: issue.manifest.kind,
    name: issue.manifest.metadata?.name as string,
  };
  const filePath = (issue.manifest.metadata as { source?: string } | undefined)?.source;
  const data = { resource, filePath, path: issue.path };
  if (issue.annotation === "referrer") {
    // Mirrors ZONE_PROVIDER_UNRESOLVED: a filter naming no kind matches no
    // referrer, so the rule would pass on every manifest while checking
    // nothing — reported at the kind that wrote it, since the consumer
    // cannot see that the check is inert.
    return {
      severity: DiagnosticSeverity.Error,
      code: "REFERRER_RULE_INVALID",
      source: SOURCE,
      message:
        `x-telo-referrer-rules 'referrer: ${issue.ref}' at '${issue.path}' names no kind. ` +
        `The prefix must be an import alias declared in this file's 'imports:' map, ` +
        `'Self' for a kind in this library, or 'Telo' for a built-in. A filter that ` +
        `matches nothing leaves the rule inert. Known aliases: ` +
        `${issue.knownAliases?.join(", ") || "(none)"}.`,
      data,
    };
  }
  if (issue.annotation === "reachable") {
    // A walk finding no reference of a kind that does not exist checks
    // nothing, while every resource reads as passing it.
    return {
      severity: DiagnosticSeverity.Error,
      code: "RESOURCE_RULE_INVALID",
      source: SOURCE,
      message:
        `x-telo-resource-rules 'reachable.kind: ${issue.ref}' at '${issue.path}' names no kind. ` +
        `The prefix must be an import alias declared in this file's 'imports:' map, ` +
        `'Self' for a kind in this library, or 'Telo' for a built-in. A walk for a kind that ` +
        `does not exist finds nothing, so the rule checks nothing. Known aliases: ` +
        `${issue.knownAliases?.join(", ") || "(none)"}.`,
      data,
    };
  }
  if (issue.annotation === "resourceRuleKinds" || issue.annotation === "referrerRuleKinds") {
    // `satisfies` against a kind that does not exist holds for nothing, so the
    // rule would judge every declaration as outside the list.
    const family = issue.annotation === "resourceRuleKinds" ? "resource" : "referrer";
    return {
      severity: DiagnosticSeverity.Error,
      code: family === "resource" ? "RESOURCE_RULE_INVALID" : "REFERRER_RULE_INVALID",
      source: SOURCE,
      message:
        `x-telo-${family}-rules 'kinds' entry '${issue.ref}' at '${issue.path}' names no kind. ` +
        `The prefix must be an import alias declared in this file's 'imports:' map, ` +
        `'Self' for a kind in this library, or 'Telo' for a built-in. 'satisfies' against a kind that ` +
        `does not exist holds for nothing. Known aliases: ` +
        `${issue.knownAliases?.join(", ") || "(none)"}.`,
      data,
    };
  }
  if (issue.annotation === "zone") {
    // Mirrors X_TELO_REF_UNRESOLVED: an unresolvable provider kind would
    // leave the requirement silently unenforced — no provider ever
    // matches a kind that does not exist.
    return {
      severity: DiagnosticSeverity.Error,
      code: "ZONE_PROVIDER_UNRESOLVED",
      source: SOURCE,
      message:
        `x-telo-requires-zone '${issue.ref}' at '${issue.path}' names no kind. The prefix ` +
        `must be an import alias declared in this file's 'imports:' map, 'Self' for a kind ` +
        `in this library, or 'Telo' for a built-in. An unresolvable zone would leave the ` +
        `requirement silently unenforced. Known aliases: ` +
        `${issue.knownAliases?.join(", ") || "(none)"}.`,
      data,
    };
  }
  if (issue.reason === "legacy") {
    return {
      severity: DiagnosticSeverity.Warning,
      code: "X_TELO_REF_LEGACY_IDENTITY",
      source: SOURCE,
      message:
        `x-telo-ref '${issue.ref}' at '${issue.path}' uses the deprecated ` +
        `'<namespace>/<module>#<Kind>' form. Write the target as an alias-qualified kind ` +
        `instead — '<Alias>.<Kind>' for a module declared in this file's 'imports:' map, ` +
        `'Self.<Kind>' for a kind in this library, or 'Telo.<Kind>' for a built-in kind.`,
      data,
    };
  }
  if (issue.reason === "gated") {
    const name = issue.ref.slice(issue.ref.indexOf(".") + 1);
    const module = issue.gate?.module;
    if (module !== undefined && !defs.resolve(`${module}.${name}`)) {
      const libraryDoc = loadedLibraryDocument(moduleDocuments, module);
      return {
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message: `x-telo-ref at '${issue.path}': ${undeclaredKindMessage(issue.ref, module, name, removedKindReason(libraryDoc, name))}`,
        data,
      };
    }
    return {
      severity: DiagnosticSeverity.Error,
      code: "KIND_NOT_EXPORTED",
      source: SOURCE,
      message:
        `x-telo-ref '${issue.ref}' at '${issue.path}' targets a kind module ` +
        `'${issue.gate?.module}' does not export. Add ` +
        `'${issue.ref.slice(issue.ref.indexOf(".") + 1)}' to that module's exports.kinds. ` +
        `Exported kinds: ${issue.gate?.exported.join(", ") || "(none)"}.`,
      data,
    };
  }
  return {
    severity: DiagnosticSeverity.Error,
    code: "X_TELO_REF_UNRESOLVED",
    source: SOURCE,
    message:
      `x-telo-ref '${issue.ref}' at '${issue.path}' names no kind. The prefix must be an ` +
      `import alias declared in this file's 'imports:' map, 'Self' for a kind in this ` +
      `library, or 'Telo' for a built-in kind. An unresolvable constraint would ` +
      `leave the slot accepting any resource. Known aliases: ` +
      `${issue.knownAliases?.join(", ") || "(none)"}.`,
    data,
  };
}

/** One mapping from a ref-slot issue to a diagnostic — the shape is identical
 *  for the schema-level and the manifest-level (dynamic selector) checks. */
export function refSlotIssueDiagnostic(issue: RefSlotIssue): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: issue.code,
    source: SOURCE,
    message: issue.message,
    data: {
      resource: { kind: issue.manifest.kind, name: issue.manifest.metadata?.name as string },
      filePath: (issue.manifest.metadata as { source?: string } | undefined)?.source,
      path: issue.path,
    },
  };
}
