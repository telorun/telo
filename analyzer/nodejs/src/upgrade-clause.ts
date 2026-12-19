import type { LoadedGraph } from "./loaded-types.js";
import { moduleOrigins } from "./module-origin.js";

/**
 * What an import-anchored refusal of a defect written in each file adds, keyed
 * by file source: only a file of an artifact module whose files carried core
 * migrations — published with an earlier telo's spellings, so a version
 * published for this telo may load. The repair is `telo upgrade` on the entry's
 * file when only the entry writes an import leaving its editable modules for
 * that module, `telo upgrade -r` when any path-reached library beneath it does.
 * Only `imports:` edges count: the command rewrites and follows no scoped
 * import. Browser-safe.
 */
export function upgradeClausesOf(graph: LoadedGraph): Map<string, string> {
  const origins = moduleOrigins(graph);
  const imported = (source: string) =>
    [...(graph.importEdges.get(source)?.values() ?? [])].map((edge) => edge.targetSource).filter((t) => graph.modules.has(t));
  const reached = new Set([graph.rootSource]);
  for (const source of reached) for (const target of imported(source)) reached.add(target);
  // Each artifact module's editable importers: every editable module writing an
  // import that reaches it through artifact modules alone, on any chain.
  const leftFrom = new Map<string, Set<string>>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const source of reached) {
      const from = origins.get(source) === "editable" ? [source] : [...(leftFrom.get(source) ?? [])];
      if (from.length === 0) continue;
      for (const target of imported(source)) {
        if (origins.get(target) !== "artifact") continue;
        let into = leftFrom.get(target);
        if (!into) leftFrom.set(target, (into = new Set()));
        for (const importer of from) {
          if (into.has(importer)) continue;
          into.add(importer);
          changed = true;
        }
      }
    }
  }
  const clauses = new Map<string, string>();
  for (const [source, importers] of leftFrom) {
    const mod = graph.modules.get(source)!;
    const files = [mod.owner, ...mod.partials];
    const codes = [...new Set(files.flatMap((file) => file.migrations.rewrites.map((rewrite) => rewrite.code)))].sort();
    if (codes.length === 0) continue;
    const command = [...importers].every((importer) => importer === graph.rootSource) ? "telo upgrade" : "telo upgrade -r";
    const clause = `; it uses spellings of an earlier telo (${codes.join(", ")}); a version published for this telo may load: run \`${command}\` on this file`;
    for (const file of files) clauses.set(file.source, clause);
  }
  return clauses;
}
