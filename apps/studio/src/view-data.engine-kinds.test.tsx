import {
  AnalysisRegistry,
  Loader,
  StaticAnalyzer,
  collectModuleDocuments,
  flattenForAnalyzer,
  type ManifestSource,
} from "@telorun/analyzer";
import type { ViewModel } from "@telorun/editor-protocol";
import { buildViewModel, KindSchemas } from "@telorun/ide-support";
import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ResourceSchemaForm } from "./components/resource-schema-form";
import { useEngineKinds } from "./hooks/useEngineKinds";
import { KindSchemaStore } from "./language/kind-schema-store";
import { loadWorkspace } from "./loader";
import { LocalStorageAdapter } from "./loader/adapters/local-storage";
import { buildModuleViewData } from "./view-data";
import { withCreatedReferences } from "./components/created-references";
import { kindOfEntry } from "./components/views/topology/module-graph-view/exports-node";
import { moduleGraphFromData } from "./language/module-graph-from-data";
import { structuredModelOf } from "./language/structured-model";
import { normalizePath } from "./loader/paths";
import { serializeModuleDocument } from "./yaml-document";

afterEach(cleanup);

const APP = "/ws/app/telo.yaml";
const LIBRARY = "/ws/acme/telo.yaml";

/** `Acme.Banner` extends `Acme.Panel` in merge form, so its form takes the
 *  panel's `size` beside its own `title`. */
const FILES: Record<string, string> = {
  [APP]: `kind: Telo.Application
metadata:
  name: Shop
imports:
  Acme: ../acme
---
kind: Acme.Banner
metadata:
  name: header
title: Welcome
`,
  [LIBRARY]: `kind: Telo.Library
metadata:
  name: Acme
  version: 1.0.0
---
kind: Telo.Abstract
metadata:
  name: Panel
capability: Telo.Runnable
schema:
  type: object
  properties:
    size: { title: Panel size, type: string }
---
kind: Telo.Definition
metadata:
  name: Banner
extends: Self.Panel
schema:
  type: object
  additionalProperties: false
  properties:
    title: { title: Banner title, type: string }
---
kind: Telo.Definition
metadata:
  name: Menu
capability: Telo.Runnable
schema:
  type: object
  required: [items]
  properties:
    items: { type: array, items: { type: string } }
`,
};

/** The view model the module's engine serves for `files`, its kinds carrying
 *  their schema digests, and the engine's answer to `telo/kindSchema`. */
async function engineOf(files: Record<string, string>) {
  const source: ManifestSource = {
    supports: (url) => url.startsWith("/"),
    async read(url) {
      const path = url.endsWith(".yaml") ? url : `${url}/telo.yaml`;
      const text = files[path];
      if (text === undefined) throw new Error(`no file ${path}`);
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
  };
  const graph = await new Loader([source]).loadGraph(APP, { desugarImports: true, migrate: true });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
  const kindSchemas = new KindSchemas(graph, registry);
  const model = await kindSchemas.withDigests(
    buildViewModel({
      owner: `file://${APP}`,
      revision: 1,
      graph,
      registry,
      analysis: registry.analysisOf(manifests),
      uriOfSource: (path) => `file://${path}`,
      documents: {},
    }),
  );
  return { model: JSON.parse(JSON.stringify(model)) as ViewModel, kindSchemas };
}

async function studioWorkspace(files: Record<string, string> = FILES) {
  const adapter = new LocalStorageAdapter("/ws");
  for (const [path, text] of Object.entries(files)) await adapter.writeFile(path, text);
  return loadWorkspace("/ws", adapter, adapter);
}

/** A store over an engine that serves kind schemas when `advertises`, recording
 *  every kind asked for. */
function storeOver(engine: { kindSchemas: KindSchemas }, advertises: boolean) {
  const asked: string[] = [];
  const store = new KindSchemaStore(
    {
      supportsKindSchema: () => advertises,
      kindSchema: (modulePath, kind) => {
        asked.push(kind);
        return engine.kindSchemas.answer(kind);
      },
    },
    (message) => {
      throw new Error(message);
    },
  );
  return { store, asked };
}

it("draws a merge-form child's form with its parent's field from the engine's schema", async () => {
  const engine = await engineOf(FILES);
  const { store } = storeOver(engine, true);
  const { result } = renderHook(() => useEngineKinds(store, APP, engine.model));
  await waitFor(() => expect(result.current?.get("Acme.Banner")?.schema).toBeDefined());

  const workspace = await studioWorkspace();
  const banner = buildModuleViewData(workspace, workspace.modules.get(APP)!, result.current).kinds.get(
    "Acme.Banner",
  )!;
  expect(banner.capability).toBe("Telo.Runnable");
  render(<ResourceSchemaForm schema={banner.schema} document={banner.schema} values={{}} onChange={() => undefined} />);
  expect(screen.getByText("Panel size")).toBeTruthy();
  expect(screen.getByText("Banner title")).toBeTruthy();
});

it("asks for no schema again after an edit that leaves every definition alone", async () => {
  const engine = await engineOf(FILES);
  const { store, asked } = storeOver(engine, true);
  const { result, rerender } = renderHook(({ model }) => useEngineKinds(store, APP, model), {
    initialProps: { model: engine.model },
  });
  await waitFor(() => expect(result.current?.get("Acme.Banner")?.schema).toBeDefined());
  const before = asked.length;

  const edited = await engineOf({ ...FILES, [APP]: FILES[APP]!.replace("title: Welcome", "title: Hello") });
  rerender({ model: edited.model });
  expect(asked.length).toBe(before);
  expect(result.current?.get("Acme.Banner")?.schema).toBeDefined();
});

it("reads the kinds itself for an engine that does not serve kind schemas", async () => {
  const engine = await engineOf(FILES);
  const { store, asked } = storeOver(engine, false);
  const { result } = renderHook(() => useEngineKinds(store, APP, engine.model));
  expect(result.current).toBeNull();
  expect(asked).toEqual([]);

  const workspace = await studioWorkspace();
  const banner = buildModuleViewData(workspace, workspace.modules.get(APP)!, result.current).kinds.get(
    "Acme.Banner",
  )!;
  expect(Object.keys(banner.schema.properties as object)).toEqual(["title"]);
});

it("hands the creation paths what the engine says a new declaration of a kind is written with", async () => {
  const engine = await engineOf(FILES);
  const { store } = storeOver(engine, true);
  const { result } = renderHook(() => useEngineKinds(store, APP, engine.model));
  await waitFor(() => expect(result.current?.get("Acme.Menu")?.schema).toBeDefined());

  const workspace = await studioWorkspace();
  const kinds = buildModuleViewData(workspace, workspace.modules.get(APP)!, result.current).kinds;
  expect(kinds.get("Acme.Menu")!.newDeclaration).toEqual({ items: [] });
  expect(kinds.get("Acme.Banner")!.newDeclaration).toEqual({});
});

/** The app declaring a kind of its own named like a built-in one. */
const OWN_SEQUENCE: Record<string, string> = {
  ...FILES,
  [APP]: `${FILES[APP]}---
kind: Telo.Definition
metadata:
  name: Sequence
capability: Telo.Runnable
schema:
  type: object
  required: [stages]
  properties:
    stages: { type: array, items: { type: string } }
`,
};

it("creates a built-in kind the engine lists with what it says a new one is written with", async () => {
  const engine = await engineOf(FILES);
  const { store, asked } = storeOver(engine, true);
  const { result } = renderHook(() => useEngineKinds(store, APP, engine.model));
  await waitFor(() => expect(result.current?.get("Telo.Sequence")?.schema).toBeDefined());
  expect(asked).toContain("Telo.Sequence");

  const workspace = await studioWorkspace();
  const kinds = buildModuleViewData(workspace, workspace.modules.get(APP)!, result.current).kinds;
  const created = withCreatedReferences(
    workspace,
    APP,
    [{ source: { kind: "Telo.Application", name: "Shop" }, concretePath: "targets[0]", target: null, createKind: "Telo.Sequence" }],
    () => "flow",
    kinds,
  );
  const file = serializeModuleDocument(created.workspace.documents.get(normalizePath(APP))!.loaded.documents);
  expect(file).toContain("---\nkind: Telo.Sequence\nmetadata:\n  name: flow\nsteps: []\n");
});

it("keeps a module's own kind apart from the built-in of its name, in the dialog, a picker and the canvas", async () => {
  const engine = await engineOf(OWN_SEQUENCE);
  const { store } = storeOver(engine, true);
  const { result } = renderHook(() => useEngineKinds(store, APP, engine.model));
  await waitFor(() => {
    expect(result.current?.get("Telo.Sequence")?.schema).toBeDefined();
    expect(result.current?.get("Shop.Sequence")?.schema).toBeDefined();
  });

  const workspace = await studioWorkspace(OWN_SEQUENCE);
  const kinds = buildModuleViewData(workspace, workspace.modules.get(APP)!, result.current).kinds;
  expect(kinds.get("Shop.Sequence")!.newDeclaration).toEqual({ stages: [] });
  expect(kinds.get("Telo.Sequence")!.newDeclaration).toEqual({ steps: [] });
  expect(kinds.get("Telo.Sequence")!.builtin).toBe(true);

  const structured = structuredModelOf(engine.model, kinds);
  expect(structured.kindNamesForRef!("Telo.Sequence")).toEqual(["Telo.Sequence"]);
  expect(structured.kindNamesForRef!("Shop.Sequence")).toEqual(["Shop.Sequence"]);

  expect(kindOfEntry(moduleGraphFromData(engine.model.moduleGraph!), "Sequence")).toBe("Shop.Sequence");
});

it("keeps the bundled built-in kinds, written with no members, for a model that lists none", async () => {
  const engine = await engineOf(FILES);
  const graph = engine.model.moduleGraph!;
  const older = { ...engine.model, moduleGraph: { ...graph, kinds: graph.kinds.filter((kind) => !kind.builtin) } };
  const { store } = storeOver(engine, true);
  const { result } = renderHook(() => useEngineKinds(store, APP, older));
  await waitFor(() => expect(result.current?.get("Acme.Banner")?.schema).toBeDefined());

  const workspace = await studioWorkspace();
  const sequence = buildModuleViewData(workspace, workspace.modules.get(APP)!, result.current).kinds.get(
    "Telo.Sequence",
  )!;
  expect(sequence.builtin).toBe(true);
  expect(sequence.newDeclaration).toBeUndefined();
});
