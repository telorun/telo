import {
  AnalysisRegistry,
  Loader,
  StaticAnalyzer,
  collectModuleDocuments,
  flattenForAnalyzer,
  type ManifestSource,
} from "@telorun/analyzer";
import type { ViewModel } from "@telorun/editor-protocol";
import { buildViewModel } from "@telorun/ide-support";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { afterEach, expect, it } from "vitest";
import { moduleGraphFromData } from "../../../language/module-graph-from-data";
import { structuredModelOf } from "../../../language/structured-model";
import { loadWorkspace } from "../../../loader";
import { LocalStorageAdapter } from "../../../loader/adapters/local-storage";
import { buildModuleViewData } from "../../../view-data";
import { PickCanvas } from "../pick-canvas";

afterEach(cleanup);

const REPO = resolvePath(process.cwd(), "../..");
const APP = "/ws/starters/apps/console-io/telo.yaml";
const FILES = [APP, "/ws/modules/console/telo.yaml"];
const read = (path: string) => readFileSync(REPO + path.slice("/ws".length), "utf8");

/** The view model the module's engine serves for the console starter. */
async function engineModel(): Promise<ViewModel> {
  const source: ManifestSource = {
    supports: (url) => url.startsWith("/ws/"),
    async read(url) {
      const path = url.endsWith(".yaml") ? url : `${url}/telo.yaml`;
      return { text: read(path), source: path };
    },
    resolveRelative(base, relative) {
      const parts = base.split("/").slice(0, -1);
      for (const part of relative.split("/")) {
        if (part === "..") parts.pop();
        else if (part !== ".") parts.push(part);
      }
      return parts.join("/");
    },
  };
  const graph = await new Loader([source]).loadGraph(APP, { desugarImports: true, migrate: true });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
  const model = buildViewModel({
    owner: `file://${APP}`,
    revision: 1,
    graph,
    registry,
    analysis: registry.analysisOf(manifests),
    uriOfSource: (path) => `file://${path}`,
    documents: {},
  });
  return JSON.parse(JSON.stringify(model)) as ViewModel;
}

async function renderSession(withModel: boolean) {
  const adapter = new LocalStorageAdapter("/ws");
  for (const path of FILES) await adapter.writeFile(path, read(path));
  const workspace = await loadWorkspace("/ws", adapter, adapter);
  const viewData = buildModuleViewData(workspace, workspace.modules.get(APP)!);
  const engine = await engineModel();
  const model = structuredModelOf(engine, viewData.kinds);
  const session = viewData.manifest.resources.find((r) => r.name === "session")!;

  render(
    <PickCanvas
      viewData={viewData}
      resource={session}
      schema={viewData.kinds.get(session.kind)!.schema}
      resolvedResources={[]}
      registry={model}
      structuredModel={withModel ? model : null}
      moduleGraph={withModel && engine.moduleGraph ? moduleGraphFromData(engine.moduleGraph) : null}
      onUpdateResource={() => undefined}
      onCreateAndLink={() => undefined}
      onSelectResource={() => undefined}
      onSelect={() => undefined}
      onBackgroundClick={() => undefined}
      hideHeader
    />,
  );
}

it("marks no step calling an imported instance unresolved in the detail panel's form", async () => {
  await renderSession(true);
  expect(screen.getByText("asked")).toBeTruthy();
  expect(screen.queryAllByText("unresolved")).toEqual([]);
});

it("opens a step's typed inputs contract in the detail panel's form, as on the canvas", async () => {
  await renderSession(true);
  const hinted = (text: string) => document.querySelectorAll(`[data-tooltip="${text}"]`);
  expect(hinted("The invoked resource declares no input type — edit these in Source")).toHaveLength(0);
  expect(hinted("Edit the arguments passed to this step").length).toBeGreaterThan(0);
});
