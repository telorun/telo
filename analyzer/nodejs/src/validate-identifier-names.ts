import { appendConcreteKey } from "@telorun/sdk";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";

import {
  moduleScopedDefResolver,
  type AliasResolver,
  type ModuleScopes,
} from "./alias-resolver.js";
import type { CallGraph, CallGraphNode } from "./call-graph.js";
import {
  instanceDeclaresSignature,
  isCallableKind,
  readParams,
  type SignatureParam,
} from "./callable-signature.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { inheritedCapability, type DefResolver } from "./extends-resolution.js";
import {
  isTypeLevelDocument,
  checkName,
  type NameLevel,
  type NameViolation,
} from "./identifier-name.js";
import { isKindDocument } from "./kind-declaration.js";
import { isReservedKindPrefix, reservedModuleNameMessage } from "./reserved-kind-prefix.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";

/**
 * Every author-written name in one pass — resource instances, kinds, modules,
 * import aliases, step names and `variables` / `secrets` / `ports` keys. The
 * rules and their rationale are in `identifier-name.ts`; this file only decides
 * what each name IS and where to report it.
 *
 * One pass rather than a check bolted onto each surface's own validator: the
 * rule is identical everywhere, and seven copies of it would drift the way the
 * dot rule already had (enforced for resources, unenforced for steps, aliases
 * and config declarations, which reach CEL through the same identifier space).
 *
 * **Step names come from a declaration's references, never from a walk of our
 * own.** Their walk (`declarationReferences`) is the analyzer's only step-array
 * recursion and carries each step's name and concrete path, which is exactly
 * what a diagnostic needs; the whole pass reads them off the call graph that
 * links them, a key off the declaration's references with no graph. Re-walking
 * would be a second answer to "what steps exist".
 *
 * **Scoped to the entry's own modules, at every tier including the errors.** A
 * published dependency's naming is not the consumer's to fix, and reporting an
 * error they cannot act on is worse than not reporting it — the standing
 * precedent of `X_TELO_REF_UNRESOLVED` and `validate-extends`. The library's
 * own author sees all of it when their module is analyzed as a root.
 *
 * Browser-safe.
 */
export function validateIdentifierNames(
  manifests: ResourceManifest[],
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  rootModules: Set<string>,
  graph: CallGraph,
  scopes: ModuleScopes,
): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(registry, aliases, scopes);
  for (const manifest of manifests) out.push(...manifestNameFindings(manifest, resolveDef, rootModules));
  for (const node of graph.nodes.values()) out.push(...stepNameFindings(node, graph, rootModules));
  return out;
}

/**
 * The names one declaration writes — its own, its module block keys and its
 * parameters — and the names of `steps`, the steps its body writes: the same verdicts the whole pass reaches for it, read
 * off that declaration alone, a name's verdict reading only the name and its
 * kind's level.
 */
export function declarationNameFindings(
  manifest: ResourceManifest,
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  rootModules: Set<string>,
  steps: readonly { readonly name?: string; readonly path: string }[],
  scopes: ModuleScopes,
): AnalysisDiagnostic[] {
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(registry, aliases, scopes);
  const out = manifestNameFindings(manifest, resolveDef, rootModules);
  const owner = { kind: manifest.kind, name: manifest.metadata?.name as string, manifest };
  for (const step of steps) out.push(...namedStepFindings(step, owner, rootModules));
  return out;
}

/** Whether the pass may report a name `manifest` writes or a step of it. */
export function writesJudgedNames(manifest: ResourceManifest, rootModules: ReadonlySet<string>): boolean {
  const metadata = manifest.metadata as Record<string, unknown> | undefined;
  if (!manifest.kind || typeof metadata?.name !== "string" || metadata.xTeloOrigin) return false;
  const ownModule = metadata.module as string | undefined;
  return !ownModule || rootModules.has(ownModule);
}

type ScopedDefResolver = ReturnType<typeof moduleScopedDefResolver<ResourceDefinition>>;

function manifestNameFindings(
  manifest: ResourceManifest,
  resolveDef: ScopedDefResolver,
  rootModules: Set<string>,
): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];
  const metadata = manifest.metadata as Record<string, unknown> | undefined;
  const name = typeof metadata?.name === "string" ? metadata.name : undefined;
  if (!manifest.kind || !name) return out;

  // A name synthesized by inline extraction (`TestAdd_steps_0_invoke`) is
  // derived from the author's own names, not written — reporting its shape
  // would blame them for a spelling this pass's own pipeline chose.
  if (metadata?.xTeloOrigin) return out;
  // A declaration a choice makes is named by the tag, judged once with it.
  if (metadata?.xTeloChoice) return out;

  // A kind-only stand-in for a `resources:` entry carries the name the author
  // wrote in that block, and the block's own keys are checked below — on the
  // module doc, where the name is written and a squiggle can land.
  if (isInjectedDeclaration(manifest)) return out;

  const ownModule = metadata?.module as string | undefined;
  if (ownModule && !rootModules.has(ownModule)) return out;

  const level = levelFor(manifest, resolveDef, ownModule);
  push(out, checkName(name, level, surfaceFor(manifest)), {
    kind: manifest.kind,
    manifest,
    name,
    filePath: metadata?.source as string | undefined,
    path: "metadata.name",
  });

  // A module's name is a kind prefix, and two prefixes are the runtime's. An
  // import's alias and an imported library's name are refused by the loader,
  // which is what keeps a dependency named `Telo` out of the registry.
  if (
    (manifest.kind === "Telo.Application" || manifest.kind === "Telo.Library") &&
    isReservedKindPrefix(name)
  ) {
    out.push({
      severity: DiagnosticSeverity.Error,
      code: "KIND_PREFIX_RESERVED",
      source: SOURCE,
      message: `${printedKindOf(manifest)}/${name}: ${reservedModuleNameMessage(name)}`,
      data: {
        resource: { kind: manifest.kind, name },
        filePath: metadata?.source as string | undefined,
        path: "metadata.name",
      },
    });
  }

  // The module doc's config contract. Each key becomes `variables.<key>` /
  // `secrets.<key>` / `ports.<key>` in CEL, so it lives in the same
  // identifier space as a resource name and breaks the same way. An
  // import's `variables:` / `secrets:` are deliberately NOT checked — those
  // keys are the imported library's declarations, so a violation there is
  // the library author's, reported when their module is analyzed as a root.
  if (manifest.kind === "Telo.Application" || manifest.kind === "Telo.Library") {
    // `resources:` and `needs:` join them: a library's resource inputs and
    // needs are named in the same identifier space (`!ref connection`,
    // `resources.connection`) and break the same way.
    for (const field of ["variables", "secrets", "ports", "resources", "needs"] as const) {
      const block = (manifest as Record<string, unknown>)[field];
      if (!block || typeof block !== "object" || Array.isArray(block)) continue;
      for (const key of Object.keys(block as Record<string, unknown>)) {
        push(out, checkName(key, "value", `${singular(field)} name`), {
          kind: manifest.kind,
          manifest,
          name,
          filePath: metadata?.source as string | undefined,
          path: appendConcreteKey(field, key),
        });
      }
    }
  }

  // A function's parameters: each one is a CEL binding inside its body, read
  // by bare name, so it breaks the way any other binding name does.
  for (const [index, param] of (signatureParamsOf(manifest, resolveDef, ownModule) ?? []).entries()) {
    if (typeof param.name !== "string") continue;
    push(out, checkName(param.name, "value", "parameter name"), {
      kind: manifest.kind,
      manifest,
      name,
      filePath: metadata?.source as string | undefined,
      path: `params[${index}].name`,
    });
  }
  return out;
}

function stepNameFindings(
  node: CallGraphNode,
  graph: CallGraph,
  rootModules: Set<string>,
): AnalysisDiagnostic[] {
  if (node.type !== "step") return [];
  const owner = graph.nodes.get(node.owner);
  return owner?.type === "resource" ? namedStepFindings(node, owner, rootModules) : [];
}

/** A step's name, judged on the declaration whose body writes it. */
function namedStepFindings(
  node: { readonly name?: string; readonly path: string },
  owner: { readonly kind: string; readonly name: string; readonly manifest: ResourceManifest },
  rootModules: Set<string>,
): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];
  if (!node.name) return out;
  const ownerMeta = owner.manifest.metadata as Record<string, unknown> | undefined;
  if (ownerMeta?.xTeloOrigin) return out;
  const ownModule = ownerMeta?.module as string | undefined;
  if (ownModule && !rootModules.has(ownModule)) return out;

  push(out, checkName(node.name, "value", "step name"), {
    kind: owner.kind,
    name: owner.name,
    filePath: ownerMeta?.source as string | undefined,
    path: `${node.path}.name`,
  });
  return out;
}

/**
 * A resource instance is value-level, EXCEPT when its capability is
 * `Telo.Type`: a named shape has no runtime instance, is referenced from
 * `inputType:` / `outputType:` type slots and resolves as
 * `telo:<module>/<Name>`, so its name denotes a type despite being declared as
 * a resource. Capability-driven rather than by kind name, so no resource kind
 * is hardcoded here.
 *
 * **The capability is the INHERITED one**, not the leaf declaration. Capability
 * is inherited and immutable along `extends` — a kind omits it to take its
 * ancestor's — so reading the leaf answers `undefined` for every kind that does,
 * and the fallback then calls a type a value. That is not hypothetical: it is
 * exactly the legacy JSON Schema kind, a pure alias of the built-in (`extends:
 * Telo.JsonSchema`, no `capability:` of its own), so a shape declared through
 * the deprecated spelling was reported as miscased while the identical
 * declaration written as `kind: Telo.JsonSchema` was not. Renaming on that
 * report is worse than the warning: `extends:` between two named shapes is not a
 * reference slot, so the inheritance edge does not move with the name.
 *
 * An unresolvable kind falls back to value level — the honest default, since
 * `UNDEFINED_KIND` already reports the real problem and guessing type level
 * would stack a case error on top of it.
 */
export function levelFor(
  manifest: ResourceManifest,
  resolveDef: DefResolver & { in(kind: string, module?: string): ResourceDefinition | undefined },
  ownModule: string | undefined,
): NameLevel {
  if (isTypeLevelDocument(manifest)) return "type";
  // The top-level lookup is in the module that WROTE the `kind:` — a root one,
  // the others having been skipped above — while the chain walk re-scopes at
  // every hop, since an `extends` alias belongs to the file declaring it.
  const def = resolveDef.in(manifest.kind as string, ownModule);
  return inheritedCapability(def, resolveDef) === "Telo.Type" ? "type" : "value";
}

/** The parameter list `manifest` declares as a signature: on a callable kind
 *  document, or on an instance whose callable kind lists `params` in its schema.
 *  Anywhere else a `params:` field is configuration, named by its kind. */
function signatureParamsOf(
  manifest: ResourceManifest,
  resolveDef: DefResolver & { in(kind: string, module?: string): ResourceDefinition | undefined },
  ownModule: string | undefined,
): readonly SignatureParam[] | undefined {
  if (manifest.kind === "Telo.Definition" || manifest.kind === "Telo.Abstract") {
    return isCallableKind(manifest as unknown as ResourceDefinition, resolveDef)
      ? readParams(manifest)
      : undefined;
  }
  const def = resolveDef.in(manifest.kind as string, ownModule);
  if (!isCallableKind(def, resolveDef) || !instanceDeclaresSignature(def, resolveDef, "params")) {
    return undefined;
  }
  return readParams(manifest);
}

/** The noun phrase a diagnostic uses as its subject. */
function surfaceFor(manifest: ResourceManifest): string {
  if (isKindDocument(manifest)) return "kind name";
  switch (manifest.kind) {
    case "Telo.Application":
    case "Telo.Library":
      return "module name";
    case "Telo.Import":
      return "import alias";
    default:
      return "resource name";
  }
}

function singular(field: "variables" | "secrets" | "ports" | "resources" | "needs"): string {
  return field === "variables"
    ? "variable"
    : field === "secrets"
      ? "secret"
      : field === "ports"
        ? "port"
        : field === "needs"
          ? "need"
          : "resource input";
}

function push(
  out: AnalysisDiagnostic[],
  violation: NameViolation | undefined,
  at: { kind: string; name: string; filePath: string | undefined; path: string; manifest?: ResourceManifest },
): void {
  if (!violation) return;
  out.push({
    severity: violation.severity,
    code: violation.code,
    source: SOURCE,
    message: `${at.manifest ? printedKindOf(at.manifest) : at.kind}/${at.name}: ${violation.message}`,
    data: {
      resource: { kind: at.kind, name: at.name },
      filePath: at.filePath,
      path: at.path,
    },
  });
}
