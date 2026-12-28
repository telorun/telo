// Two declarations sharing one name in one namespace: what shares a name at the
// kernel, what tells two declarations apart from one document read twice, and
// the `DUPLICATE_RESOURCE_NAME` finding.

import type { ResourceManifest } from "@telorun/sdk";
import type { FindingOrder } from "./finding-order.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { messageLead } from "./declaration-label.js";
import { printedKindOf } from "./kind-spelling.js";
import { isModuleKind } from "./module-kinds.js";
import { moduleIdentityOfDocument } from "./module-identity.js";
import { injectedNeedOf } from "./need-type.js";
import { scopeSiteKey } from "./scope-address.js";
import { scopeMemberOf } from "./scope-members.js";
import { atWrittenPlace, declaredPlaceOf, reportedAtDeclaredPlace } from "./declared-place.js";
import { isGeneratedDeclaration } from "./generated-name.js";

const SOURCE = "telo-analyzer";

/** What a name IS on one side of a collision. The three shapes share the
 *  kernel's one namespace but read as different things to an author — an alias
 *  is not a resource, and a module's own name is not a declaration inside it —
 *  so calling all three "resource name" describes two of them wrongly. */
function describeNamed(m: ResourceManifest, name: string): string {
  if (m.kind === "Telo.Import") return `import alias '${name}'`;
  if (isModuleKind(m.kind)) return `this module's own name (${printedKindOf(m)} '${name}')`;
  return `resource ${printedKindOf(m)}/${name}`;
}

/**
 * WHAT SHARES A NAME AT THE KERNEL.
 *
 * `registerManifest` keys on `metadata.name` alone, per module context, for
 * EVERY kind — so an import alias, a kind definition and an ordinary resource
 * are one namespace. This check used to model a narrower one: `Telo.Import` was
 * excluded outright, on the stated grounds that an alias "lives in a separate
 * namespace from resources", and `Telo.Definition` / `Telo.Abstract` fell out
 * through the ref-validation skip set, which answers a different question. All
 * three passed `telo check` and then died at boot with `ERR_DUPLICATE_RESOURCE`
 * — an application named after one of its own imports (`metadata.name: Schedule`
 * beside `Schedule: oci://…/scheduler`) being the shape that reaches an author,
 * since nothing about the two lines looks like one name written twice.
 *
 * Grouped per DECLARING MODULE, which is what makes including imports sound: a
 * library's own `Telo.Import` / `Telo.Definition` docs are forwarded into a
 * consumer's flat set, and two modules sharing an alias (`Console` in an app and
 * again in a library it imports) is ordinary rather than a collision. A module
 * doc carries no `metadata.module` and IS its own scope — that is what puts an
 * application's own name in the same group as its imports.
 *
 * Kept apart from the resolution lookup it used to share a map with: that one
 * must hold resolution targets alone, so the two disagree about membership by
 * design and merging them re-keyed every bare-name reference.
 */
export function duplicateNameDiagnostics(
  resources: ResourceManifest[],
  isForeign: (r: ResourceManifest) => boolean,
  moduleOf: (r: ResourceManifest) => string | undefined,
  order: FindingOrder | undefined,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];

  const moduleDocNames = new Set<string>();
  for (const r of resources) {
    if (isModuleKind(r.kind) && moduleIdentityOfDocument(r) !== undefined) {
      moduleDocNames.add(moduleIdentityOfDocument(r)!);
    }
  }
  // A module doc belongs in the scope its OWN resources are in. Flattened, they
  // carry `metadata.module` equal to its identity, so it scopes to itself — which is
  // what puts an application's name beside its imports. Unflattened (a hand-built
  // fixture, a single-file editor analysis) nothing is stamped, so its resources
  // sit in the unnamed scope and the doc has to join them there or a collision
  // with one of them splits across two groups and goes unreported.
  const stampedModules = new Set<string>();
  for (const r of resources) {
    const m = moduleOf(r);
    if (m) stampedModules.add(m);
  }

  // scope → name → declarations, so no separator has to be safe against a name.
  const byScope = new Map<string, Map<string, ResourceManifest[]>>();
  const seen = new Set<string>();
  for (const r of resources) {
    if (!r.metadata?.name || isForeign(r)) continue;
    // A declaration a choice makes holds the tag's name, which the choice
    // reading judges once against its namespace.
    if ((r.metadata as { xTeloChoice?: unknown }).xTeloChoice) continue;
    // A need's collision is the need table's, at its `needs:` key.
    if (injectedNeedOf(r)) continue;
    const name = r.metadata.name as string;
    // A scope member shares a namespace with its scope's other members alone:
    // it may shadow a module-level name.
    const member = scopeMemberOf(r);
    const identity = isModuleKind(r.kind) ? moduleIdentityOfDocument(r) : undefined;
    const module = isModuleKind(r.kind)
      ? (identity !== undefined && stampedModules.has(identity) ? identity : "")
      : (moduleOf(r) ?? "");
    // A scope with no module doc in this set is an imported library's, whose
    // doc `selectModuleManifestsForAnalysis` drops — its internals are its own
    // author's to fix, and its own `telo check` reports them.
    if (module !== "" && moduleDocNames.size > 0 && !moduleDocNames.has(module)) continue;
    const scope = member ? scopeSiteKey(member.site) : module;
    // Dedup pipeline echoes — the same physical document emitted twice through
    // an analyzer host's pipeline (telo studio walks a file reachable as both an
    // entry module and an `include:` partial). Keyed on (kind, name, source,
    // sourceLine), so two textually-distinct docs in one file keep separate
    // fingerprints and still trip the diagnostic.
    const fingerprint = writtenFingerprint(r, name);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    let names = byScope.get(scope);
    if (!names) byScope.set(scope, (names = new Map()));
    const existing = names.get(name);
    if (existing) existing.push(r);
    else names.set(name, [r]);
  }

  for (const names of byScope.values()) {
    for (const [name, list] of names) {
      if (list.length <= 1) continue;
      // The earliest as written is the one the others collide with.
      const [first, ...rest] = order ? order.sortBy(list, (a, b) => order.compareDeclarations(a, b)) : list;
      for (const dup of rest) {
        const found = duplicateNameDiagnostic(dup, first, name);
        if (found) diagnostics.push(found);
      }
    }
  }
  return diagnostics;
}

/** What tells two declarations of one name apart from one document read twice. */
export function writtenFingerprint(m: ResourceManifest, name: string): string {
  const meta = m.metadata as unknown as { source?: string; sourceLine?: number };
  const inside = declaredPlaceOf(m);
  return inside
    ? `${m.kind} ${name} ${inside.source} ${inside.sourceLine} ${inside.path}`
    : `${m.kind} ${name} ${meta.source} ${meta.sourceLine}`;
}

/** `DUPLICATE_RESOURCE_NAME` for `dup` colliding with `first`, declared earlier
 *  in one namespace. */
export function duplicateNameDiagnostic(
  dup: ResourceManifest,
  first: ResourceManifest,
  name: string,
): AnalysisDiagnostic | undefined {
  // Two imports sharing an alias is ONE defect with its own diagnostic
  // (`DUPLICATE_IMPORT_ALIAS`), which says what to do about it; reporting
  // it again here would describe one mistake as two.
  if (dup.kind === "Telo.Import" && first.kind === "Telo.Import") return undefined;
  const dupMeta = dup.metadata as { source?: string; sourceLine?: number } | undefined;
  const dupScope = scopeMemberOf(dup);
  const inside = declaredPlaceOf(dup);
  // The precomputed range matters because editor hosts resolve positions
  // via a `${file}::${kind}::${name}` lookup, which collides on duplicates.
  // A scope member is anchored by its path inside its holder instead.
  const range =
    !dupScope && !inside && typeof dupMeta?.sourceLine === "number"
      ? {
          start: { line: dupMeta.sourceLine, character: 0 },
          end: { line: dupMeta.sourceLine, character: Number.MAX_SAFE_INTEGER },
        }
      : undefined;
  const found: AnalysisDiagnostic = {
    severity: DiagnosticSeverity.Error,
    code: "DUPLICATE_RESOURCE_NAME",
    source: SOURCE,
    message:
      `${messageLead(dup, name)}${describeNamed(dup, name)} collides with ` +
      `${describeNamed(first, name)} declared earlier — ` +
      (dupScope
        ? `the kernel registers both under '${name}' in the '${dupScope.site.field}' scope ` +
          `of ${isGeneratedDeclaration(dupScope.holder) ? `the inline ${printedKindOf(dupScope.holder)}` : `${printedKindOf(dupScope.holder)}/${dupScope.holder.metadata?.name as string}`}, so opening ` +
          `that scope fails. `
        : `the kernel registers both under '${name}' in one namespace, so boot fails with ` +
          `ERR_DUPLICATE_RESOURCE. `) +
      `Rename one of them.`,
    ...(range ? { range } : {}),
    data: { resource: { kind: dup.kind, name }, filePath: dupMeta?.source, path: "metadata.name" },
  };
  if (inside) return reportedAtDeclaredPlace(found, inside, "metadata.name");
  // A document is where it says it is, which the name it shares cannot tell.
  return dupScope ? found : atWrittenPlace(found);
}
