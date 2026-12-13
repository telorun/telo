import {
  AnalysisRegistry,
  Loader,
  StaticAnalyzer,
  collectModuleDocuments,
  flattenForAnalyzer,
  type GraphNode,
  type GraphRow,
  type ManifestSource,
} from "@telorun/analyzer";
import type { ViewModel } from "@telorun/editor-protocol";
import { buildViewModel } from "@telorun/ide-support";
import { readFileSync, existsSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleGraphFromData } from "../../../../language/module-graph-from-data";
import { celEvalModeAtPointer } from "../../../resource-schema-form/cel-utils";
import type { JsonSchemaProperty } from "../../../resource-schema-form/types";
import { rowInputsSelection } from "./row-inputs";

const REPO = resolvePath(process.cwd(), "../..") + "/";
const WS = "/ws";

/** The real manifests of the repository, read from disk as the workspace holds
 *  them, under `/ws/<repository path>`. */
function diskSource(read: Map<string, string>): ManifestSource {
  const resolve = (url: string) => (url.endsWith(".yaml") ? url : `${url}/telo.yaml`);
  const disk = (path: string) => REPO + path.slice(WS.length + 1);
  return {
    supports: (url) => url.startsWith(`${WS}/`),
    async read(url) {
      const path = resolve(url);
      const text = readFileSync(disk(path), "utf8");
      read.set(path, text);
      return { text, source: path };
    },
    resolveRelative(base, relative) {
      const parts = base.split("/").slice(0, -1);
      for (const part of relative.split("/")) {
        if (part === "..") parts.pop();
        else if (part !== ".") parts.push(part);
      }
      return parts.join("/");
    },
    async entryAt(base, relative) {
      return existsSync(disk(this.resolveRelative(base, relative))) ? "file" : undefined;
    },
  };
}

/** A repository manifest as studio draws it: the engine's module graph, and
 *  the schema of each kind it holds. */
async function studioProjection(entry: string) {
  const path = `${WS}/${entry}`;
  const graph = await new Loader([diskSource(new Map())]).loadGraph(path, { desugarImports: true, migrate: true });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
  const built = buildViewModel({
    owner: `file://${path}`,
    revision: 1,
    graph,
    registry,
    analysis: registry.analysisOf(manifests),
    uriOfSource: (p) => `file://${p}`,
    documents: { [`file://${path}`]: 1 },
  });
  const model = JSON.parse(JSON.stringify(built)) as ViewModel;
  const moduleGraph = moduleGraphFromData(model.moduleGraph!);
  const schemaOf = (kind: string) => registry.resolveDefinition(kind)?.schema as JsonSchemaProperty | undefined;
  return { moduleGraph, schemaOf };
}

/** Each row of `hostKind` that opens an argument map, with the mode the panel
 *  resolves for the map and for one of its entries. */
async function argumentForms(entry: string, hostKind: string) {
  const { moduleGraph, schemaOf } = await studioProjection(entry);
  const forms: { pointer: string; map: string | null; field: string | null }[] = [];
  for (const node of moduleGraph.nodes.filter((n) => n.kind === hostKind)) {
    for (const row of node.rows as GraphRow[]) {
      const selection = rowInputsSelection(node as GraphNode, row, moduleGraph, null);
      if (!selection) continue;
      expect(selection.celEval).toBeUndefined();
      const schema = schemaOf(node.canonicalKind ?? node.kind);
      forms.push({
        pointer: selection.pointer,
        map: celEvalModeAtPointer(schema, selection.pointer),
        field: celEvalModeAtPointer(schema, `${selection.pointer}/x`),
      });
    }
  }
  return forms;
}

describe("the argument forms a module graph's rows open", () => {
  it("reads a sequence step's arguments per call", async () => {
    const forms = await argumentForms("modules/alert-rules/tests/saved-inputs.yaml", "Telo.Sequence");
    expect(forms.length).toBeGreaterThan(0);
    expect(forms.every((form) => form.map === "runtime" && form.field === "runtime")).toBe(true);
  }, 120_000);

  it("reads a route handler's arguments per call", async () => {
    const forms = await argumentForms("modules/http-server/tests/computed-response-headers.yaml", "Http.Api");
    expect(forms.map((form) => form.pointer)).toEqual(["/routes/0/inputs", "/routes/1/inputs"]);
    expect(forms.every((form) => form.map === "runtime" && form.field === "runtime")).toBe(true);
  }, 120_000);

  it("opens no row for a saved rule's inputs", async () => {
    expect(await argumentForms("modules/alert-rules/tests/saved-inputs.yaml", "AlertRules.RuleGroup")).toEqual([]);
  }, 120_000);

  it("opens no row for a renderer press's inputs", async () => {
    expect(await argumentForms("modules/ui/tests/call-tree-when.yaml", "Ui.Page")).toEqual([]);
  }, 120_000);
});
