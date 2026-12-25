import type { ImportEdge, LoadedGraph, LoadedModule, ScopedImportEdge } from "./loaded-types.js";
import { isModuleKind } from "./module-kinds.js";
import {
  compareParsedModuleVersions,
  parseModuleVersion,
  type ParsedModuleVersion,
} from "./module-version-order.js";
import { scopedMemberPath } from "./scoped-imports.js";
import { stronglyConnected } from "./strongly-connected.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";

const SOURCE = "telo-analyzer";

/** Every module a load read, with its imports as written. */
export type ReadModules = Pick<LoadedGraph, "rootSource" | "modules" | "importEdges" | "scopedImportEdges">;

/** Which version of each module location is loaded. */
export interface VersionReconciliation {
  /** Each replaced version's canonical source → the source of the version
   *  loaded in its place. Only versions that competed are listed. */
  overrides: Map<string, string>;
  /** What each replaced version lost to, keyed as `overrides` is. */
  replaced: ReadonlyMap<string, ReplacedVersion>;
}

interface ReplacedVersion {
  location: string;
  loser: VersionedModule;
  winner: VersionedModule;
  /** Whether the versions of the location disagree on their major, or one of
   *  them cannot be read. */
  conflict: boolean;
}

interface VersionedModule {
  source: string;
  version: string;
  /** `null` for a version that cannot be read, which makes its location a
   *  conflict: nothing says it is compatible with any other. */
  parsed: ParsedModuleVersion | null;
  text: string;
}

/** The location of an import ref: the ref without its version. Two refs share
 *  one when they address the same module at different versions, whatever
 *  transport owns them:
 *
 *    "std/acme@0.3.0"                 → "std/acme"
 *    "oci://ghcr.io/acme/s3@1.2.0"    → "oci://ghcr.io/acme/s3"
 *    "https://x.com/lib/telo.yaml"    → itself (a URL carries no version)
 *
 *  `null` for a path, which addresses one file: two local libraries that agree
 *  on `metadata.name` are distinct modules. It compares ref spellings alone, so
 *  one module reached by an `oci://` ref and by a path or a direct URL is two
 *  locations. */
function refLocation(ref: string): string | null {
  const base = ref.split("#")[0];
  if (!base || base.startsWith(".") || base.startsWith("/") || base.startsWith("file:")) {
    return null;
  }
  const lastSlash = base.lastIndexOf("/");
  const at = base.lastIndexOf("@");
  return at > lastSlash && at > 0 ? base.slice(0, at) : base;
}

function versionedModule(mod: LoadedModule): VersionedModule {
  const doc = mod.owner.manifests.find((m) => m && isModuleKind(m.kind));
  const declared = (doc?.metadata as { version?: unknown } | undefined)?.version;
  const version = typeof declared === "string" ? declared : "";
  return { source: mod.owner.source, version, parsed: parseModuleVersion(version), text: mod.owner.text };
}

/** Every import `mod` writes, under `imports:` and in its scopes. */
function importsOf(read: ReadModules, mod: LoadedModule): ImportEdge[] {
  return [mod.owner, ...mod.partials].flatMap((file) => [
    ...(read.importEdges.get(file.source)?.values() ?? []),
    ...(read.scopedImportEdges?.get(file.source) ?? []),
  ]);
}

/** The highest version; the lower source of two equal ones, and any version over
 *  one that cannot be read. */
function highestVersion(members: readonly VersionedModule[]): VersionedModule {
  return members.reduce((best, member) => {
    const order =
      member.parsed && best.parsed
        ? compareParsedModuleVersions(member.parsed, best.parsed)
        : Number(member.parsed !== null) - Number(best.parsed !== null);
    return order > 0 || (order === 0 && member.source < best.source) ? member : best;
  });
}

/**
 * Choose one version for every module location (an import ref without its
 * version) an application loads, over everything its load read.
 *
 * Only imports written in modules the application loads ask for a version. So
 * locations are settled after every location that can import them — one leads to
 * another when any version of it read imports the other — and a location no
 * loaded module imports is not loaded at all. Among locations that import each
 * other in a cycle every version requested inside the cycle counts, its
 * requester replaced or not: only a set that never shrinks settles there.
 *
 * The highest version asked for wins, whatever the majors; the entry wins its
 * location at any version. Everything is read as a set, so the order imports are
 * written in decides nothing. Pure and browser-safe.
 */
export function reconcileModuleVersions(read: ReadModules): VersionReconciliation {
  const locationOf = new Map<string, string>();
  const targetsOf = new Map<string, readonly string[]>();
  for (const [source, mod] of read.modules) {
    const edges = importsOf(read, mod);
    targetsOf.set(source, edges.map((edge) => edge.targetSource));
    for (const edge of edges) {
      const location = refLocation(edge.targetRef);
      const known = locationOf.get(edge.targetSource);
      if (location !== null && (known === undefined || location < known)) locationOf.set(edge.targetSource, location);
    }
  }
  const locationAt = (source: string) => locationOf.get(source) ?? source;

  const nodes = new Map<string, number>();
  for (const source of read.modules.keys()) {
    const location = locationAt(source);
    if (!nodes.has(location)) nodes.set(location, nodes.size);
  }
  const leadsTo = [...nodes].map(() => new Set<number>());
  for (const [source, targets] of targetsOf) {
    for (const target of targets) leadsTo[nodes.get(locationAt(source))!]!.add(nodes.get(locationAt(target))!);
  }
  const componentOf = stronglyConnected(leadsTo.map((targets) => [...targets]));

  const asked = new Map<number, Set<string>>();
  const ask = (source: string): boolean => {
    const component = componentOf[nodes.get(locationAt(source))!]!;
    const sources = asked.get(component);
    if (!sources) asked.set(component, new Set([source]));
    else if (sources.has(source)) return false;
    else sources.add(source);
    return true;
  };
  ask(read.rootSource);

  const overrides = new Map<string, string>();
  const replaced = new Map<string, ReplacedVersion>();
  // A component is numbered after every one it leads to, so the last is settled first.
  for (let component = Math.max(...componentOf); component >= 0; component--) {
    const requested = asked.get(component);
    if (!requested) continue;
    const isInside = (source: string) => componentOf[nodes.get(locationAt(source))!] === component;

    const entered = [...requested];
    // A set visits what is added to it on the way.
    for (const source of requested) {
      for (const target of targetsOf.get(source)!) if (isInside(target)) ask(target);
    }

    const versions = new Map<string, VersionedModule[]>();
    for (const source of requested) {
      const version = versionedModule(read.modules.get(source)!);
      const list = versions.get(locationAt(source));
      if (list) list.push(version);
      else versions.set(locationAt(source), [version]);
    }
    const winnerOf = new Map<string, VersionedModule>();
    for (const [location, members] of versions) {
      winnerOf.set(location, members.find((m) => m.source === read.rootSource) ?? highestVersion(members));
    }

    const loaded = new Set(entered.map((source) => winnerOf.get(locationAt(source))!.source));
    for (const source of loaded) {
      for (const target of targetsOf.get(source)!) {
        if (isInside(target)) loaded.add(winnerOf.get(locationAt(target))!.source);
        else ask(target);
      }
    }

    for (const [location, members] of versions) {
      const winner = winnerOf.get(location)!;
      if (!loaded.has(winner.source)) continue;
      const majors = new Set(members.map((m) => m.parsed?.major));
      const conflict = majors.size > 1 || members.some((m) => m.parsed === null);
      for (const loser of members) {
        if (loser === winner) continue;
        overrides.set(loser.source, winner.source);
        replaced.set(loser.source, { location, loser, winner, conflict });
      }
    }
  }

  return { overrides, replaced };
}

/** The finding at an import naming a replaced version: `file` declares it, under
 *  `imports:` as `alias` or as the scope member it is. None where the version
 *  loaded instead is one of the same major — an additive change, chosen as a
 *  package manager chooses — or the same version with the same content. */
export function replacedImportFinding(
  reconciliation: VersionReconciliation,
  file: string,
  edge: ImportEdge | ScopedImportEdge,
  alias: string,
): AnalysisDiagnostic | undefined {
  const lost = reconciliation.replaced.get(edge.targetSource);
  if (!lost) return undefined;
  const { location, loser, winner, conflict } = lost;
  const data =
    "holders" in edge
      ? {
          filePath: file,
          resource: { kind: edge.holderKind, name: edge.holders[0]!.name },
          path: scopedMemberPath(edge.place),
        }
      : { filePath: file, path: `imports.${alias}` };
  if (conflict) {
    return {
      severity: DiagnosticSeverity.Error,
      code: "MODULE_VERSION_CONFLICT",
      source: SOURCE,
      message:
        `Module '${location}' is imported at incompatible major versions: ` +
        `${loser.version || "<unknown>"} here and ${winner.version || "<unknown>"} elsewhere in the same graph. ` +
        `Major versions can carry breaking changes and cannot be reconciled automatically — ` +
        `align every importer on one major.`,
      data,
    };
  }
  if (loser.version !== winner.version || loser.text === winner.text) return undefined;
  return {
    severity: DiagnosticSeverity.Warning,
    code: "MODULE_VERSION_HOISTED",
    source: SOURCE,
    message:
      `Module '${location}@${winner.version}' is imported from two sources whose contents ` +
      `differ ('${loser.source}' and '${winner.source}'). Using '${winner.source}' for every ` +
      `importer — pin a single source to remove the ambiguity.`,
    data,
  };
}
