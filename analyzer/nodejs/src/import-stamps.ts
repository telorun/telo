import type { ResourceManifest } from "@telorun/sdk";
import type { NeedDeclaration } from "./need-type.js";
import type { ResourceInput } from "./resource-input.js";

/**
 * Import stamps: what flatten writes onto each `Telo.Import`'s `metadata` about the
 * library it reaches (declared resources, resolved source, shared lifecycle,
 * required resources and needs).
 * `flatten-for-analyzer.ts` re-exports every name here.
 */

/** Stamp `metadata.declaredResources` — every resource name the target library
 *  declares, exported or not — onto every `Telo.Import`. The flattened set keeps
 *  only a library's exports, so without it a consumer's CEL call to a private
 *  function reads the same as a call to nothing; the kernel tells the two apart
 *  (`ERR_FUNCTION_NOT_EXPORTED`), and so must `telo check`. On `metadata` for
 *  the reason `exportedKinds` is. */
export function stampDeclaredResources(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  declared: ReadonlyMap<string, readonly string[]>,
): void {
  for (const { manifest, targetModule } of imports) {
    const names = declared.get(targetModule);
    if (!names) continue;
    (manifest.metadata as Record<string, unknown>).declaredResources = [...names];
  }
}

/** Stamp `metadata.resolvedSource` — the canonical resolved URL of an import's
 *  target — onto every `Telo.Import`. It is the identity the kernel keys a
 *  singleton's registry on, so a check that has to decide whether two imports
 *  reach the SAME library has to key on it too: `resolvedModuleName` is the
 *  module's own name, which two versions of it share. */
export function stampResolvedSource(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetSource: string }>,
): void {
  for (const { manifest, targetSource } of imports) {
    (manifest.metadata as Record<string, unknown>).resolvedSource = targetSource;
  }
}

/** Stamp `metadata.sharedLibrary` onto every `Telo.Import` whose target declares
 *  `lifecycle: shared`, so the consumer's pass can reject the per-import
 *  overrides a singleton has no room for. Stamped on `metadata` for the same
 *  reason `exportedKinds` is — the `Telo.Import` schema forbids extra top-level
 *  fields. */
export function stampSharedLifecycle(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  shared: ReadonlySet<string>,
): void {
  for (const { manifest, targetModule } of imports) {
    if (!shared.has(targetModule)) continue;
    (manifest.metadata as Record<string, unknown>).sharedLibrary = true;
  }
}

/** Stamp `metadata.requiredResources` — the target library's declared
 *  `resources:` block, with each kind constraint CANONICALIZED in the library's
 *  own alias scope — onto every `Telo.Import` whose target declares one.
 *
 *  Canonicalized here because this is the only point where the target's own
 *  import edges are in hand: the consumer's pass sees the flattened list, from
 *  which the library doc and its alias scope are both gone, so an entry written
 *  `Acme.Connection` would otherwise be read against whatever the CONSUMER
 *  happens to alias `Sql` to. Stamped on `metadata` for the same reason
 *  `exportedKinds` is — the `Telo.Import` schema forbids extra top-level
 *  fields. An entry whose alias resolves to nothing is stamped with its kind
 *  unchanged; `validate-resource-inputs.ts` reports that against the library
 *  that wrote it. The entries declared `optional: true` are stamped beside it
 *  as `metadata.optionalResources`, by name. */
export function stampRequiredResources(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  declared: ReadonlyMap<string, readonly ResourceInput[]>,
  aliasToModule: (module: string, alias: string) => string | undefined,
): void {
  for (const { manifest, targetModule } of imports) {
    const inputs = declared.get(targetModule);
    if (!inputs?.length) continue;
    // A plain name → canonical-kind MAP, deliberately not a list of
    // `{name, kind}` objects: that shape is character-identical to a resolved
    // `!ref`, and every reference walk in the analyzer recognises a reference by
    // exactly those two keys — so the stamp would be read as a malformed
    // reference sitting in `metadata`.
    const table: Record<string, string> = {};
    for (const input of inputs) {
      table[input.name] = canonicalizeInputKind(input.kind, targetModule, aliasToModule);
    }
    (manifest.metadata as Record<string, unknown>).requiredResources = table;
    const optional = inputs.filter((input) => input.optional).map((input) => input.name);
    if (optional.length > 0) (manifest.metadata as Record<string, unknown>).optionalResources = optional;
  }
}

/** One need of an import's target, as stamped by {@link stampRequiredNeeds}:
 *  its kind as the target WROTE it — resolved by the reader in the target's own
 *  alias scope, which the analysis holds, so a kind the target reaches through a
 *  re-export resolves to its true owner. */
export interface RequiredNeed {
  kind: string;
  optional: boolean;
  parameters?: unknown;
  version?: unknown;
  features?: unknown;
}

/** Stamp `metadata.requiredNeeds` — the target library's declared `needs:` —
 *  onto every `Telo.Import` whose target declares any: the consumer's pass sees
 *  the flattened list, from which the library doc is gone. Keyed by need name;
 *  an entry carries no `name` field, so it can never read as a resolved
 *  reference. */
export function stampRequiredNeeds(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  declared: ReadonlyMap<string, readonly NeedDeclaration[]>,
): void {
  for (const { manifest, targetModule } of imports) {
    const needs = declared.get(targetModule);
    if (!needs?.length) continue;
    const table: Record<string, RequiredNeed> = {};
    for (const need of needs) {
      table[need.name] = {
        kind: need.kind,
        optional: need.optional,
        ...(need.parameters !== undefined ? { parameters: need.parameters } : {}),
        ...(need.version !== undefined ? { version: need.version } : {}),
        ...(need.features !== undefined ? { features: need.features } : {}),
      };
    }
    (manifest.metadata as Record<string, unknown>).requiredNeeds = table;
  }
}

/** The dotted path of every `parameters:` the `metadata.requiredNeeds` stamp
 *  on an import carries — the target's own, copied, never authored here. */
export function stampedNeedParametersPaths(manifest: ResourceManifest): string[] {
  const stamp = (manifest.metadata as { requiredNeeds?: unknown } | undefined)?.requiredNeeds;
  if (!stamp || typeof stamp !== "object") return [];
  return Object.entries(stamp as Record<string, RequiredNeed>)
    .filter(([, need]) => need?.parameters !== undefined)
    .map(([name]) => `metadata.requiredNeeds.${name}.parameters`);
}

/** `Alias.Kind` → `<owning module>.Kind` in the DECLARING library's scope.
 *  `Self.` names the library itself and `Telo.` the kernel built-ins, both of
 *  which cross no import edge. An unresolvable prefix is returned unchanged. */
function canonicalizeInputKind(
  kind: string,
  ownModule: string,
  aliasToModule: (module: string, alias: string) => string | undefined,
): string {
  const dot = kind.indexOf(".");
  if (dot <= 0) return kind;
  const alias = kind.slice(0, dot);
  const suffix = kind.slice(dot + 1);
  if (alias === "Self") return `${ownModule}.${suffix}`;
  if (alias === "Telo") return kind;
  const module = aliasToModule(ownModule, alias);
  return module ? `${module}.${suffix}` : kind;
}
