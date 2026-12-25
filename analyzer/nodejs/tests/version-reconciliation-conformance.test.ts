import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DependencyVerdictMemo } from "../src/dependency-verdicts.js";
import { locateDiagnostic } from "../src/diagnostic-location.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import type { LoadedGraph } from "../src/loaded-types.js";
import { Loader } from "../src/manifest-loader.js";
import { inMemorySource } from "./in-memory-manifest-source.js";

/** `analyzer/version-reconciliation-conformance/`: which modules an application that
 *  reaches a module at several versions loads, held to the case's literals and to a
 *  check of the same files with every replaced reference rewritten. */
interface Case {
  id: string;
  about: string;
  entry: string;
  files: Record<string, string[]>;
  loaded: string[];
  overrides: Record<string, string>;
  versionFindings: unknown[];
  rewrite?: Record<string, string>;
}

const { cases } = JSON.parse(
  readFileSync(new URL("../../version-reconciliation-conformance/vectors.json", import.meta.url), "utf8"),
) as { cases: Case[] };

type Files = Record<string, string[]>;

function mapLines(files: Files, change: (lines: string[]) => string[]): Files {
  return Object.fromEntries(Object.entries(files).map(([source, lines]) => [source, change(lines)]));
}

/** Every `imports:` map written in the opposite order. */
function reversedImports(lines: string[]): string[] {
  const start = lines.indexOf("imports:");
  if (start < 0) return lines;
  const end = lines.findIndex((line, i) => i > start && !line.startsWith("  "));
  const stop = end < 0 ? lines.length : end;
  return [...lines.slice(0, start + 1), ...lines.slice(start + 1, stop).reverse(), ...lines.slice(stop)];
}

function rewritten(lines: string[], rewrite: Record<string, string>): string[] {
  return lines.map((line) =>
    Object.entries(rewrite).reduce((text, [older, newer]) => text.split(older).join(newer), line),
  );
}

function load(files: Files, entry: string): Promise<LoadedGraph> {
  const texts = Object.fromEntries(Object.entries(files).map(([source, lines]) => [source, `${lines.join("\n")}\n`]));
  return new Loader([inMemorySource(texts)]).loadGraph(entry, { desugarImports: true, migrate: true });
}

/** Everything `telo check` reports, each at the range it is shown at, in a canonical order. */
async function checked(graph: LoadedGraph): Promise<string[]> {
  const { diagnostics } = await analyzeLoadedGraph(graph, {
    hostVersions: { node: process.versions.node },
    memo: new DependencyVerdictMemo(),
  });
  return diagnostics
    .map((d) => JSON.stringify({ ...d, range: locateDiagnostic(graph, d)?.range }, null, 1))
    .sort();
}

describe("version reconciliation conformance", () => {
  for (const { id, entry, files, loaded, overrides, versionFindings, rewrite } of cases) {
    for (const order of ["written", "reversed"] as const) {
      const ordered = order === "written" ? files : mapLines(files, reversedImports);

      it(`${id}: loads one version of each module, imports ${order}`, async () => {
        const graph = await load(ordered, entry);
        const sources = [...graph.modules.keys()];
        if (order === "written") expect(sources).toEqual(loaded);
        else expect([...sources].sort()).toEqual([...loaded].sort());
        expect(Object.fromEntries(graph.overrides)).toEqual(overrides);
        expect(graph.versionDiagnostics).toEqual(versionFindings);
      });

      if (!rewrite) continue;
      it(`${id}: is checked as its rewritten form is, imports ${order}`, async () => {
        const graph = await load(ordered, entry);
        const plain = await load(mapLines(ordered, (lines) => rewritten(lines, rewrite)), entry);
        expect([...graph.modules.keys()]).toEqual([...plain.modules.keys()]);
        expect([...graph.moduleIdentities!.entries()]).toEqual([...plain.moduleIdentities!.entries()]);
        expect(await checked(graph)).toEqual(await checked(plain));
      });
    }
  }
});
