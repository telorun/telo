/**
 * The imports the analysed modules write over a union, each where it is
 * present: what a pass judging what an import hands its library reads.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { expansionTagLabel } from "@telorun/templating";
import { isAlternatives, type ConditionedExpansion, type Holding } from "./conditioned-expansion.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { compareCodePoints } from "./finding-order.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { entryImports, type EntryImport, type ReachingImport } from "./reaching-import.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isResolvedReference } from "./resolved-reference.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { isScopedImport, scopeHoldersOf } from "./scoped-import-identity.js";
import type { ScopedImportEntry, ScopedImportIndex } from "./scoped-import-index.js";
import { pathText } from "./template-expansion.js";
import { kindSatisfies } from "./reference-kind-check.js";

/** An import of the entry's own modules, and where it is present. */
export interface HeldEntryImport extends EntryImport {
  readonly holding: Holding;
  /** For an import a declaration holds as a scope member: where it is written. */
  readonly scoped?: ScopedImportEntry;
}

/** Where a finding about what `entry` supplies for the resource input `input`
 *  is reported. */
export function suppliedInputAnchor(entry: EntryImport, input: string): ReachingImport {
  return { ...entry.anchor, path: `${entry.anchor.path}.resources.${input}` };
}

/** A supplied reference as its import writes it. */
export function suppliedName(value: unknown): string {
  const target = isResolvedReference(value) ? value : refSentinelTarget(value);
  return target ? (target.alias === undefined ? target.name : `${target.alias}.${target.name}`) : String(value);
}

/** Whether `supplied` is of the kind a resource input takes, `required` being
 *  that kind canonical. One that is not is `RESOURCE_INPUT_KIND_MISMATCH`'s to
 *  refuse, and says nothing else of what the library does with the input. */
export function suppliesKind(
  supplied: ResourceManifest,
  required: string,
  { defs, aliases, aliasesByModule }: { defs: DefinitionRegistry; aliases: AliasResolver; aliasesByModule: Map<string, AliasResolver> },
): boolean {
  const { metadata, kind } = supplied;
  const canonical = moduleAliasScope(metadata, aliases, aliasesByModule).resolveKind(kind) ?? kind;
  return kindSatisfies(canonical, required, defs, isInjectedDeclaration(supplied));
}

/** The entry's imports over the union, each where it is present: its
 *  top-level `Telo.Import` documents, then the scoped imports its declarations
 *  write, each anchored at the member inside its holder as the union holds it —
 *  in the order a configuration's {@link entryImports} lists those it holds. */
export function heldEntryImports(union: ConditionedExpansion, rootModules: ReadonlySet<string>, scoped: ScopedImportIndex): HeldEntryImport[] {
  const imports = union.declarations.filter((d) => d.manifest.kind === "Telo.Import" && !isScopedImport(d.manifest));
  const held = new Map(imports.map((d) => [d.manifest, d] as const));
  const out: HeldEntryImport[] = entryImports(
    imports.map((d) => d.manifest),
    rootModules,
  ).map((entry) => ({ ...entry, holding: held.get(entry.manifest)! }));
  const written: ScopedImportEntry[] = [];
  for (const [module, byAlias] of scoped) {
    if (rootModules.has(module)) for (const entries of byAlias.values()) written.push(...entries);
  }
  const order = new Map(union.declarations.map((d, i) => [d.manifest, i] as const));
  written.sort(
    (a, b) =>
      (order.get(a.declaration.manifest) ?? -1) - (order.get(b.declaration.manifest) ?? -1) ||
      writtenOrder(a.declaration.manifest, a.unionKeys, b.unionKeys),
  );
  for (const entry of written) {
    const holder = entry.declaration.manifest;
    const meta = holder.metadata as { name?: unknown; source?: unknown } | undefined;
    out.push({
      manifest: entry.member as unknown as ResourceManifest,
      anchor: {
        alias: entry.place.alias,
        ...(typeof meta?.source === "string" ? { filePath: meta.source } : {}),
        path: pathText(entry.unionKeys),
        resource: { kind: (holder.kind as string | undefined) ?? expansionTagLabel(holder)!, name: String(meta?.name ?? "") },
      },
      holders: scopeHoldersOf(entry.member) ?? [],
      holding: entry.holding,
      scoped: entry,
    });
  }
  return out;
}

/** Which of two places in `declaration`, at union keys, is written first —
 *  the order a walk of the declaration's keys meets them in. */
function writtenOrder(declaration: ResourceManifest, a: readonly (string | number)[], b: readonly (string | number)[]): number {
  let at: unknown = declaration;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const [x, y] = [a[i]!, b[i]!];
    if (x !== y) {
      if (typeof x === "number" && typeof y === "number") return x - y;
      const keys = at && typeof at === "object" && !isAlternatives(at) ? Object.keys(at) : [];
      return keys.indexOf(String(x)) - keys.indexOf(String(y)) || compareCodePoints(String(x), String(y));
    }
    at = at && typeof at === "object" && !isAlternatives(at) ? (at as Record<string | number, unknown>)[x] : undefined;
  }
  return a.length - b.length;
}
