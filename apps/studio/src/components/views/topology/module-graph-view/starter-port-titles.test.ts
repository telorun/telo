// The console starter's canvas, built from its real module graph: every slot a
// port, a rail port or a row list names is titled from its kind's schema, a
// nested branch list's slot (`steps[0].then[].invoke`) included.
import { AnalysisRegistry, collectModuleDocuments, flattenForAnalyzer, Loader, StaticAnalyzer, type ManifestSource } from "@telorun/analyzer";
import type { ViewModel } from "@telorun/editor-protocol";
import { buildViewModel } from "@telorun/ide-support";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleGraphFromData } from "../../../../language/module-graph-from-data";
import { railPorts } from "./box-geometry";
import { isRequiredSlot, portTitlesFor } from "./slot-titles";

// Vitest runs from `apps/studio`.
const REPO = `${resolve(process.cwd(), "../..")}/`;
const ROOT = "/repo";

function repositorySource(): ManifestSource {
  const onDisk = (path: string) => REPO + path.slice(ROOT.length + 1);
  const manifestOf = (url: string) => (url.endsWith(".yaml") ? url : `${url}/telo.yaml`);
  const relative = (base: string, path: string) => {
    const parts = base.split("/").slice(0, -1);
    for (const part of path.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    return parts.join("/");
  };
  return {
    supports: (url) => url.startsWith(`${ROOT}/`),
    async read(url) {
      const path = manifestOf(url);
      return { text: readFileSync(onDisk(path), "utf8"), source: path };
    },
    resolveRelative: relative,
    async entryAt(base, path) {
      return existsSync(onDisk(relative(base, path))) ? "file" : undefined;
    },
  };
}

describe("the console starter's canvas", () => {
  it("titles every slot its boxes draw", async () => {
    const path = `${ROOT}/starters/apps/console-io/telo.yaml`;
    const graph = await new Loader([repositorySource()]).loadGraph(path, { desugarImports: true, migrate: true });
    const manifests = flattenForAnalyzer(graph);
    const registry = new AnalysisRegistry();
    new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
    const model = JSON.parse(
      JSON.stringify(
        buildViewModel({
          owner: `file://${path}`,
          revision: 1,
          graph,
          registry,
          analysis: registry.analysisOf(manifests),
          uriOfSource: (source) => `file://${source}`,
          documents: { [`file://${path}`]: 1 },
        }),
      ),
    ) as ViewModel;
    const moduleGraph = moduleGraphFromData(model.moduleGraph!);

    const slots: string[] = [];
    for (const node of moduleGraph.nodes) {
      const schema = registry.effectiveKind(node.canonicalKind ?? node.kind)?.schema as Record<string, unknown> | undefined;
      const named = [...node.ports, ...railPorts(node)].map((port) => port.slot);
      slots.push(...named);
      expect(() => portTitlesFor(schema, [...named, ...node.rowArrays.map((list) => list.field)])).not.toThrow();
      for (const slot of named) expect(() => isRequiredSlot(schema, slot)).not.toThrow();
    }
    expect(slots).toContain("steps[0].then[].invoke");
  });
});
