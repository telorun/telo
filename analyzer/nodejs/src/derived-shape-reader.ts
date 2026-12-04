/**
 * The derived named shapes of one analysis environment's declarations, read off
 * each declaration: what its kind's synthesizing root computes for it there, by
 * the fold the kernel runs over the same declaration. A declaration a template
 * body places — an inline one extracted from a body entry's view, or one the
 * definition's own check reads unextracted, stamped with its module — exists
 * only in the environment judging it, never in the run registering the set's
 * shapes, so a reader holding it asks this rather than the registry.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { DefinitionLookup } from "./definition-registry.js";
import { derivedShapeOf } from "./derived-shape.js";
import { inheritedCapability } from "./extends-resolution.js";
import { analyzerContractScope, valueSchemaHostOf } from "./invocation-contract.js";
import { isKindDocument } from "./kind-declaration.js";
import type { LibraryDeclarations } from "./library-declarations.js";
import { declaringModuleScope } from "./module-alias-scope.js";
import type { SchemaSynthesis } from "./synthesized-schema.js";
import { synthesisOf } from "./value-schema-slot.js";
import { judgeWithoutShapes } from "./schema-validation.js";
import { liftedReaderExtent } from "./reader-extent.js";

/** Where a declaration's kind and the references its shape crosses resolve. */
export interface DerivedShapeScope {
  readonly defs: DefinitionLookup;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: Set<string>;
  readonly libraries?: LibraryDeclarations;
}

/** Whether `m` declares a named shape its kind's schema root may derive: a
 *  declaration of a `Telo.Type` kind, named in a module, writing no `schema`. */
export function isDerivedShapeCandidate(m: ResourceManifest, scope: DerivedShapeScope): boolean {
  return typeof m.metadata?.name === "string" && mayDeriveShape(m, scope);
}

/** {@link isDerivedShapeCandidate} for a declaration named or not — an inline
 *  one stamped with the module it is written in. */
function mayDeriveShape(m: ResourceManifest, scope: DerivedShapeScope): boolean {
  const ownModule = (m.metadata as { module?: unknown } | undefined)?.module;
  if (typeof ownModule !== "string" || m.schema !== undefined) return false;
  if (typeof m.kind !== "string" || isKindDocument(m)) return false;
  const kinds = declaringModuleScope(ownModule, scope.aliases, scope);
  const definition = scope.defs.resolve(kinds.resolveKind(m.kind) ?? m.kind);
  return inheritedCapability(definition, (k) => scope.defs.resolve(k)) === "Telo.Type";
}

/** The synthesis a derived shape is folded with, its references crossed
 *  through `requests`. */
export function derivedShapeSynthesis(scope: DerivedShapeScope, requests: DeclarationRequests): SchemaSynthesis {
  const { defs, aliases, aliasesByModule, rootModules, libraries } = scope;
  return synthesisOf(
    valueSchemaHostOf(
      analyzerContractScope(
        defs,
        aliases,
        { aliasesByModule, rootModules, ...(libraries ? { libraries } : {}) },
        requests,
        judgeWithoutShapes,
      ),
    ),
  );
}

/** Each declaration's derived shape as `requests` read it, folded once per
 *  declaration; undefined for one whose kind's root derives none. An unnamed
 *  declaration — one written inline — is read in the module its metadata names.
 *  The fold is the requests' answer, so a relation reader asking it is lifted
 *  out of the reader's extent for it. */
export function derivedShapeReader(
  scope: DerivedShapeScope,
  requests: DeclarationRequests,
): (declaration: Record<string, any>) => Record<string, any> | undefined {
  let synthesis: SchemaSynthesis | undefined;
  const read = new WeakMap<object, Record<string, any> | null>();
  return (declaration) => {
    const known = read.get(declaration);
    if (known !== undefined) return known ?? undefined;
    const shape = liftedReaderExtent(() =>
      mayDeriveShape(declaration as ResourceManifest, scope)
        ? derivedShapeOf(declaration, (synthesis ??= derivedShapeSynthesis(scope, requests)))
        : undefined,
    );
    read.set(declaration, shape ?? null);
    return shape;
  };
}
