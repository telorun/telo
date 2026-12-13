import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@radix-ui/themes/styles.css";
import "../src/app/globals.css";
// Studio gets this one through its run view; this page has to ask for it.
import "@xyflow/react/dist/style.css";

import { Theme } from "@radix-ui/themes";
import {
  AnalysisRegistry,
  collectModuleDocuments,
  flattenForAnalyzer,
  HttpSource,
  Loader,
  ManifestCacheSource,
  StaticAnalyzer,
  type ManifestSource,
} from "@telorun/analyzer";
import { buildViewModel, KindSchemas, normalizeDiagnostic, type NormalizedDiagnostic } from "@telorun/ide-support";
import { createRoot } from "react-dom/client";
import { isModuleRootKind } from "../src/application-adapter";
import { DiagnosticsProvider } from "../src/components/diagnostics/DiagnosticsContext";
import { ModuleGraphView } from "../src/components/views/topology/module-graph-view/ModuleGraphView";
import type { TopologyViewProps } from "../src/components/views/topology/topology-view";
import { getModuleFiles } from "../src/diagnostics-aggregate";
import { moduleGraphFromData } from "../src/language/module-graph-from-data";
import type { EngineKind } from "../src/language/kind-schema-store";
import { structuredModelOf } from "../src/language/structured-model";
import { loadWorkspace } from "../src/loader";
import { LocalStorageAdapter } from "../src/loader/adapters/local-storage";
import { checkoutFiles, CheckoutSource } from "../src/loader/checkout-files";
import { buildModuleViewData } from "../src/view-data";

const noop = () => undefined;

async function canvasProps(manifestPath: string) {
  const dir = manifestPath.slice(0, manifestPath.lastIndexOf("/"));
  // A Studio workspace holds `telo.yaml` files, so another name is opened as one.
  const entry = `${dir}/telo.yaml`;
  const checkout = new CheckoutSource(checkoutFiles()!);
  const read = new Map<string, string>();
  const recording: ManifestSource = {
    supports: (url) => checkout.supports(url),
    async read(url) {
      const file = await checkout.read(url === entry ? manifestPath : url);
      read.set(url, file.text);
      return { text: file.text, source: url };
    },
    resolveRelative: (base, relative) => checkout.resolveRelative(base, relative),
    expandGlob: (base, patterns) => checkout.expandGlob(base, patterns),
    entryAt: (base, relative) => checkout.entryAt(base, relative),
  };

  const graph = await new Loader([new ManifestCacheSource(), recording, new HttpSource()]).loadGraph(entry, {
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
  const kindSchemas = new KindSchemas(graph, registry);
  const model = await kindSchemas.withDigests(
    buildViewModel({
      owner: `file://${entry}`,
      revision: 1,
      graph,
      registry,
      analysis: registry.analysisOf(manifests),
      uriOfSource: (source) => `file://${source}`,
      documents: { [`file://${entry}`]: 1 },
    }),
  );
  if (!model.moduleGraph) {
    throw new Error(
      ["No module graph for this manifest.", ...diagnostics.map((d) => d.message)].join("\n"),
    );
  }

  const adapter = new LocalStorageAdapter(dir);
  for (const [path, text] of read) await adapter.writeFile(path, text);
  const workspace = await loadWorkspace(dir, adapter, adapter);
  const manifest = workspace.modules.get(entry)!;

  const engineKinds = new Map(
    await Promise.all(
      model.moduleGraph.kinds.map(async (kind) => {
        const answer = await kindSchemas.answer(kind.id);
        const reading: EngineKind = {
          name: kind.name,
          capability: kind.capability ?? "",
          ...(kind.builtin ? { builtin: true as const } : {}),
          ...(answer ? { schema: answer.schema } : {}),
          ...(answer?.newDeclaration ? { newDeclaration: answer.newDeclaration } : {}),
        };
        return [kind.id, reading] as const;
      }),
    ),
  );
  const viewData = buildModuleViewData(workspace, manifest, engineKinds);
  const structuredModel = structuredModelOf(model, viewData.kinds);
  const root = viewData.manifest.resources.find((r) => isModuleRootKind(r.kind))!;

  const byResource = new Map<string, Map<string, NormalizedDiagnostic[]>>();
  const byFile = new Map<string, NormalizedDiagnostic[]>();
  for (const diagnostic of diagnostics) {
    const data = diagnostic.data as { filePath?: string; resource?: { name: string } } | undefined;
    const file = data?.filePath ?? entry;
    const normalized = normalizeDiagnostic(diagnostic, { registry });
    if (data?.resource) {
      const resources = byResource.get(file) ?? new Map<string, NormalizedDiagnostic[]>();
      byResource.set(file, resources);
      resources.set(data.resource.name, [...(resources.get(data.resource.name) ?? []), normalized]);
    } else {
      byFile.set(file, [...(byFile.get(file) ?? []), normalized]);
    }
  }

  const props: TopologyViewProps = {
    moduleGraph: moduleGraphFromData(model.moduleGraph),
    isEditableModule: () => true,
    viewData,
    structuredModel,
    refResolver: structuredModel,
    resource: root,
    schema: viewData.kinds.get(root.kind)!.schema!,
    resolvedResources: viewData.manifest.resources.map((r) => ({
      kind: r.kind,
      name: r.name,
      capability: viewData.kinds.get(r.kind)?.capability || undefined,
      config: r.fields,
    })),
    typeKinds: [],
    state: undefined,
    onStateChange: noop,
    // A saved viewport keeps the canvas from fitting itself to the window.
    viewportFor: () => ({ x: 0, y: 0, zoom: 1 }),
    onViewportChange: noop,
    selectedResource: null,
    selection: null,
    // The write handlers are present so cards draw as they do in the editor.
    onSelectResource: noop,
    onSelect: noop,
    onUpdateResource: noop,
    onCreateAndLink: noop,
    onDeleteResource: noop,
    onWriteRef: noop,
    onMoveField: noop,
    onRelocateField: noop,
    onRemoveField: noop,
    onExtractInline: noop,
    onCreateResource: noop,
    onRequestAddImport: noop,
    onFindModule: noop,
    onOpenTemplate: noop,
    onBackgroundClick: noop,
  };
  return { props, diagnostics: { byResource, byFile }, files: getModuleFiles(manifest) };
}

declare global {
  interface Window {
    canvasImageError?: string;
  }
}

try {
  const manifestPath = new URLSearchParams(location.search).get("manifest")!;
  const { props, diagnostics, files } = await canvasProps(manifestPath);
  createRoot(document.getElementById("root")!).render(
    <Theme appearance="light">
      <DiagnosticsProvider navigate={noop} diagnostics={diagnostics} activeFilePaths={files}>
        <div id="canvas" className="flex h-screen w-screen">
          <ModuleGraphView {...props} drawsModuleRoot />
        </div>
      </DiagnosticsProvider>
    </Theme>,
  );
} catch (error) {
  window.canvasImageError = error instanceof Error ? (error.stack ?? error.message) : String(error);
  throw error;
}
