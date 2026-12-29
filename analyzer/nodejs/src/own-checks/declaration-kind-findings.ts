/**
 * What a declaration's `kind` says of it: missing, not exported, unimported,
 * undeclared, abstract or deprecated, each as the diagnostic it earns.
 */
import type { OwnCheckWorld } from "./own-check-world.js";
import { type AnalysisDiagnostic, DiagnosticSeverity, DiagnosticTag } from "../types.js";
import { BUILTIN_VOCABULARY_NOT_A_MODULE } from "../builtin-vocabulary.js";
import { type DeclaredDefinition } from "../declared-definition.js";
import { type ResourceManifest } from "@telorun/sdk";
import { computeSuggestKind } from "../kind-suggest.js";
import { quoteKind, quoteKindFor, quotedKindOf, printedModuleName } from "../kind-spelling.js";
import { readDeprecation } from "../deprecation.js";
import { removedKindReason, undeclaredKindMessage } from "../undeclared-kind.js";
import { reportOwnStage } from "../cel-site-judgements.js";
import { scopeResolverForModule } from "../alias-resolver.js";
import { scopedImportKindMessage } from "../scoped-import-identity.js";
import { stampedIn } from "../analysis-families.js";
import { userFacingImplementationsOf } from "../instantiable-kind.js";

const SOURCE = "telo-analyzer";
/** What the kind of a declaration is worded from. */
export type KindFindingWorld = Pick<OwnCheckWorld, "defs" | "aliases" | "aliasesByModule" | "rootModules" | "libraries" | "scopedImportNamed">;

/** What a declaration's `kind` says of it: no kind or name, a kind its module
 *  does not export or does not import, one nothing declares, an abstract one, a
 *  deprecated one. */
export function declarationKindFindings(world: KindFindingWorld, m: ResourceManifest, declared: DeclaredDefinition): AnalysisDiagnostic[] {
  reportOwnStage("kindSite");
  const { defs, aliases, aliasesByModule, rootModules } = world;
  const filePath = (m.metadata as { source?: string } | undefined)?.source;
  const resource = { kind: m.kind, name: m.metadata?.name as string };
  const found = (diagnostic: AnalysisDiagnostic): AnalysisDiagnostic[] => [diagnostic];
  switch (declared.status) {
    case "missing":
      return found({
        severity: DiagnosticSeverity.Error,
        code: "MISSING_KIND_OR_NAME",
        source: SOURCE,
        message: "Resource is missing required 'kind' or 'metadata.name' field.",
        data: { filePath, path: declared.path },
      });
    case "gated":
      return found({
        severity: DiagnosticSeverity.Error,
        code: "KIND_NOT_EXPORTED",
        source: SOURCE,
        message:
          `Kind ${quoteKind(`${declared.module}.${m.kind.slice(m.kind.indexOf(".") + 1)}`, undefined, m.kind)} is not exported by module '${printedModuleName(declared.module)}'. ` +
          `Add '${m.kind.slice(m.kind.indexOf(".") + 1)}' to that module's exports.kinds ` +
          `to make it importable. Exported kinds: ${declared.exported.join(", ") || "(none)"}.`,
        data: { resource, filePath, path: "kind" },
      });
    case "undeclared": {
      const libraryDoc = world.libraries?.document(declared.module);
      return found({
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message: undeclaredKindMessage(m.kind, declared.module, declared.name, removedKindReason(libraryDoc, declared.name)),
        data: { resource, filePath, path: "kind" },
      });
    }
    case "unimported": {
      // The kernel resolves an entry-module resource's kind through that module's
      // own aliases alone, so a module another module imports is not reachable by
      // its name from here, however the registry keys its definitions.
      const { prefix, ownAliases } = declared;
      const suffix = m.kind.slice(prefix.length + 1);
      const repair =
        ownAliases.length > 0
          ? `This module imports it as '${ownAliases[0]}' — write '${ownAliases[0]}.${suffix}'.`
          : `It is loaded through another module's imports, which does not make its kinds ` +
            `available here — add it to this module's 'imports:'.`;
      return found({
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message:
          `Kind '${m.kind}': no module imported with alias '${prefix}' in this module. ` +
          `${repair} Known aliases: ${aliases.knownAliases().join(", ") || "(none)"}.`,
        data: {
          resource,
          filePath,
          path: "kind",
          ...(ownAliases.length > 0
            ? { suggestedKind: `${ownAliases[0]}.${suffix}`, fix: { replacement: `${ownAliases[0]}.${suffix}` } }
            : {}),
        },
      });
    }
    case "builtin-vocabulary":
      // Registered nowhere on purpose; say what the document is rather than
      // suggesting a kind of a similar spelling.
      return found({
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message: BUILTIN_VOCABULARY_NOT_A_MODULE,
        data: { resource, filePath, path: "kind" },
      });
    case "undefined": {
      // Worded by the scoped-import index's reader, which decides where each wording holds.
      const scopedImport = world.scopedImportNamed(m);
      const worded = (diagnostic: AnalysisDiagnostic) => found(stampedIn("scopedImportKinds", diagnostic));
      if (scopedImport && "place" in scopedImport) {
        return worded({
          severity: DiagnosticSeverity.Error,
          code: "UNDEFINED_KIND",
          source: SOURCE,
          message: scopedImportKindMessage(m.kind, scopedImport.place),
          data: { resource, filePath, path: "kind" },
        });
      }
      const suggestedKind = computeSuggestKind(m.kind, aliases, defs);
      const hint = suggestedKind ? ` Did you mean '${suggestedKind}'?` : "";
      return worded({
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message: `No Telo.Definition found for kind '${m.kind}'.${hint}`,
        // `suggestedKind` is kept beside the generic `fix` because it names
        // what the replacement IS; the fix is how to apply it.
        data: {
          resource,
          filePath,
          path: "kind",
          suggestedKind,
          ...(suggestedKind ? { fix: { replacement: suggestedKind } } : {}),
          ...(scopedImport ? { scopedImportOf: { ...scopedImport, kind: m.kind } } : {}),
        },
      });
    }
    case "not-instantiable": {
      // An abstract names a CONTRACT for reference slots, not something to
      // instantiate — the kernel refuses it outright at `create()`. Reported at
      // the declaration, with the kernel's hint: the concrete implementations
      // this analysis holds, spelled through the aliases this scope has, or the
      // reason there are none.
      const canonical = declared.resolvedKind ?? m.kind;
      const impls = userFacingImplementationsOf(canonical, declared.scopeResolver ?? aliases, defs);
      const kindInfo = quoteKind(canonical, undefined, m.kind);
      const hint = impls.length
        ? `instantiate a concrete implementation: ${impls.join(", ")}`
        : "no concrete implementations are registered — import a module that provides one";
      return found({
        severity: DiagnosticSeverity.Error,
        code: "ABSTRACT_KIND_INSTANTIATED",
        source: SOURCE,
        message: `Kind ${kindInfo} is abstract and cannot be instantiated directly; ${hint}.`,
        data: { resource, filePath, path: "kind" },
      });
    }
    case "ok": {
      // A kind its own author marked `metadata.deprecated` still works exactly as
      // it did, so this is a WARNING at the line that has to change. It reads the
      // kind THIS resolution found — alias- and gate-aware and scope-dependent —
      // and is entry-module-scoped: a library's internal use of a kind its own
      // author deprecated is that author's concern. No `DiagnosticFix`: `replacedBy`
      // names a kind through the DECLARING module's aliases, and a kind swap is not
      // a whole-value replacement.
      const { definition, ownModule } = declared;
      const deprecation = readDeprecation(definition.metadata);
      if (!deprecation || (ownModule && !rootModules.has(ownModule))) return [];
      // Resolved in the declaring library's scope, then spelled for the file the
      // warning lands in: `Self.Thing` means nothing there.
      const declaringScope =
        scopeResolverForModule((definition.metadata as { module?: string } | undefined)?.module, rootModules, aliasesByModule) ?? aliases;
      const replacement = deprecation.replacedBy
        ? quoteKindFor(m, declaringScope.resolveKind(deprecation.replacedBy) ?? deprecation.replacedBy)
        : undefined;
      return found({
        severity: DiagnosticSeverity.Warning,
        code: "DEPRECATED_KIND",
        source: SOURCE,
        // Warning-grade AND a deprecation: the severity says it must eventually be
        // dealt with, the tag says what it is, and an editor strikes the kind
        // through on the strength of the second.
        tags: [DiagnosticTag.Deprecated],
        message: `Kind ${quotedKindOf(m)} is deprecated: ${deprecation.reason}` + (replacement ? ` Use ${replacement} instead.` : ""),
        data: { resource, filePath, path: "kind" },
      });
    }
    default:
      return [];
  }
}
