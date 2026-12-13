import {
  AnalysisRegistry,
  type AnalysisDiagnostic,
  collectModuleDocuments,
  flattenForAnalyzer,
  Loader,
  StaticAnalyzer,
  type ManifestSource,
} from "@telorun/analyzer";
import type { ViewModel } from "@telorun/editor-protocol";
import { buildViewModel, KindSchemas } from "@telorun/ide-support";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { moduleGraphFromData } from "../../../../../language/module-graph-from-data";
import { structuredModelOf } from "../../../../../language/structured-model";
import { loadWorkspace } from "../../../../../loader";
import { LocalStorageAdapter } from "../../../../../loader/adapters/local-storage";
import type { Workspace } from "../../../../../model";
import { buildModuleViewData } from "../../../../../view-data";

/**
 * The todo starter as Studio holds it: its workspace, read from the checkout
 * through the browser workspace adapter, and the view model an engine serves
 * for a given text of its manifest, analysed in process.
 */

// Vitest runs from `apps/studio`.
const REPO = `${resolve(process.cwd(), "../..")}/`;
const ROOT = "/repo";
export const TODO_DIR = `${ROOT}/starters/apps/todo`;
export const TODO_APP = `${TODO_DIR}/telo.yaml`;
/** The console starter, analysed the same way. */
export const CONSOLE_APP = `${ROOT}/starters/apps/console-io/telo.yaml`;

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

/** The checkout, with the app's manifest read as `appText`, recording every file read. */
function repositorySource(app: string, appText: string | undefined, read: Map<string, string>): ManifestSource {
  return {
    supports: (url) => url.startsWith(`${ROOT}/`),
    async read(url) {
      const path = manifestOf(url);
      const text = path === app && appText !== undefined ? appText : readFileSync(onDisk(path), "utf8");
      read.set(path, text);
      return { text, source: path };
    },
    resolveRelative: relative,
    async entryAt(base, path) {
      return existsSync(onDisk(relative(base, path))) ? "file" : undefined;
    },
  };
}

/** The view model an engine serves for `app`'s manifest written as `appText`. */
export async function engineModel(
  appText?: string,
  app = TODO_APP,
): Promise<{ model: ViewModel; read: Map<string, string>; diagnostics: AnalysisDiagnostic[]; kindSchemas: KindSchemas }> {
  const read = new Map<string, string>();
  const graph = await new Loader([repositorySource(app, appText, read)]).loadGraph(app, {
    desugarImports: true,
    migrate: true,
  });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  const diagnostics = new StaticAnalyzer().analyze(
    manifests,
    { moduleDocuments: collectModuleDocuments(graph) },
    registry,
  );
  const built = buildViewModel({
    owner: `file://${app}`,
    revision: 1,
    graph,
    registry,
    analysis: registry.analysisOf(manifests),
    uriOfSource: (source) => `file://${source}`,
    documents: { [`file://${app}`]: 1 },
  });
  return {
    model: JSON.parse(JSON.stringify(built)) as ViewModel,
    read,
    diagnostics,
    kindSchemas: new KindSchemas(graph, registry),
  };
}

/** The starter opened in Studio: its workspace, adapter and engine model. */
export async function openTodoStarter() {
  const { model, read } = await engineModel();
  const adapter = new LocalStorageAdapter(TODO_DIR);
  for (const [path, text] of read) await adapter.writeFile(path, text);
  const workspace = await loadWorkspace(TODO_DIR, adapter, adapter);
  return { adapter, workspace, model };
}

/** What the canvas is handed for a workspace and an engine model. */
export function canvasInputs(workspace: Workspace, model: ViewModel) {
  const viewData = buildModuleViewData(workspace, workspace.modules.get(TODO_APP)!);
  return {
    viewData,
    moduleGraph: moduleGraphFromData(model.moduleGraph!),
    structuredModel: structuredModelOf(model, viewData.kinds),
  };
}
