import { builtinDocumentSchema, type GraphNode, type GraphRow, type ModuleGraph } from "@telorun/analyzer";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it, vi } from "vitest";
import { celEvalModeAtPointer } from "../../resource-schema-form/cel-utils";
import type { JsonSchemaProperty } from "../../resource-schema-form/types";
import { moduleRootResource } from "../../../application-adapter";
import {
  moveResourceFieldItem,
  rebuildManifestFromDocuments,
  removeResourceFieldItem,
  saveModuleFromDocuments,
  setModuleRootFields,
} from "../../../loader";
import type { ParsedManifest, Workspace, WorkspaceAdapter } from "../../../model";
import { parseModuleDocument } from "../../../yaml-document";
import {
  BOOT_FIELD,
  bootEntries,
  bootEntryPointer,
  bootMarkers,
  bootRows,
  bootStepArguments,
  newBootStepArguments,
  bootStepArgumentsNode,
  firstInvokedStepArguments,
  withoutBootEntries,
} from "./boot-targets";

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "x.Kind", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const targetRow = (index: number, target: string, targetNode?: string): GraphRow =>
  ({
    id: `row${index}`,
    kind: "target",
    path: `targets[${index}]`,
    array: "targets",
    index,
    depth: 0,
    target,
    ...(targetNode ? { targetNode } : {}),
  }) as GraphRow;

function graphOf(root: GraphNode, nodes: GraphNode[]): ModuleGraph {
  const all = [root, ...nodes];
  return {
    root,
    nodes: all,
    edges: [],
    regions: [],
    kinds: [],
    nodeById: (id: string) => all.find((n) => n.id === id),
    edgesFrom: () => [],
    edgesTo: () => [],
  } as ModuleGraph;
}

const applicationRoot = (rows: GraphRow[] = []): GraphNode =>
  node("app", {
    root: true,
    ownership: "root",
    kind: "Telo.Application",
    rows,
    rowArrays: [{ field: "targets", kind: "target" }],
    ports: [
      {
        slot: "targets[]",
        refs: ["Telo.Runnable", "Telo.Service"],
        capabilities: [],
        array: true,
        class: "flow",
        slots: [],
        rowOwned: true,
      },
    ],
  });

const ref = (name: string) => makeTaggedSentinel("ref", name);
const cel = (source: string) => makeTaggedSentinel("cel", source);

describe("the boot sequence's entries", () => {
  it("lists all three spellings in order, with what each runs and its guard", () => {
    const entries = bootEntries([
      ref("server"),
      { ref: ref("migrate"), when: cel("variables.migrate") },
      { name: "seed", invoke: ref("seeder"), inputs: { count: 3 } },
    ]);
    expect(entries).toEqual([
      { index: 0, form: "ref", target: "server" },
      { index: 1, form: "gated", target: "migrate", when: "variables.migrate" },
      { index: 2, form: "step", target: "seeder", name: "seed" },
    ]);
  });
});

describe("the boot marker on a resource", () => {
  it("carries its position, marks a gated entry conditional, and marks a step's target as invoked", () => {
    const graph = graphOf(
      applicationRoot([
        targetRow(0, "server", "server"),
        targetRow(1, "migrate", "migrate"),
        targetRow(2, "seeder", "seeder"),
      ]),
      [node("server"), node("migrate"), node("seeder")],
    );
    const markers = bootMarkers(
      bootEntries([
        ref("server"),
        { ref: ref("migrate"), when: cel("variables.migrate") },
        { name: "seed", invoke: ref("seeder"), when: cel("variables.seed") },
      ]),
      graph,
    );
    expect(Object.fromEntries(markers)).toEqual({
      server: [{ index: 0, position: 1, variant: "started" }],
      migrate: [{ index: 1, position: 2, variant: "started", when: "variables.migrate" }],
      seeder: [
        { index: 2, position: 3, variant: "invoked", name: "seed", when: "variables.seed" },
      ],
    });
  });
});

function applicationWorkspace(text: string): Workspace {
  const path = "/ws/app/telo.yaml";
  const manifest: ParsedManifest = {
    filePath: path,
    kind: "Application",
    metadata: { name: "app" },
    targets: [],
    imports: [],
    resources: [],
  };
  return rebuildManifestFromDocuments(
    {
      rootDir: "/ws",
      modules: new Map([[path, manifest]]),
      importGraph: new Map(),
      importedBy: new Map(),
      documents: new Map([[path, parseModuleDocument(path, text)]]),
      resourceDocIndex: new Map(),
    },
    path,
  );
}

const PATH = "/ws/app/telo.yaml";
const rootOf = (workspace: Workspace) => moduleRootResource(workspace.modules.get(PATH)!);
const textOf = (workspace: Workspace) =>
  workspace.documents.get(PATH)!.loaded.documents[0].toString();

const APP = [
  "kind: Telo.Application",
  "metadata:",
  "  name: app",
  "logging:",
  "  level: info",
  "targets:",
  "  # the server",
  "  - !ref server",
  "  - ref: !ref migrate",
  '    when: !cel "variables.migrate"',
  "  - name: seed",
  "    invoke: !ref seeder",
  "    inputs:",
  "      count: 3",
  "",
].join("\n");

describe("editing the boot sequence in the manifest", () => {
  it("removes a started resource's entry", () => {
    let workspace = applicationWorkspace(APP);
    workspace = removeResourceFieldItem(workspace, PATH, "Telo.Application", "app", bootEntryPointer(0));
    expect(textOf(workspace)).not.toContain("!ref server");
    expect(bootEntries(rootOf(workspace).fields[BOOT_FIELD]).map((e) => e.target)).toEqual([
      "migrate",
      "seeder",
    ]);
  });

  it("drops several entries starting one resource in one write", () => {
    expect(withoutBootEntries([ref("a"), ref("b"), ref("a")], [0, 2])).toEqual([ref("b")]);
  });

  it("reorders an entry in place, keeping its tag", () => {
    const workspace = moveResourceFieldItem(
      applicationWorkspace(APP),
      PATH,
      "Telo.Application",
      "app",
      bootEntryPointer(0),
      1,
    );
    expect(bootEntries(rootOf(workspace).fields[BOOT_FIELD]).map((e) => e.target)).toEqual([
      "migrate",
      "server",
      "seeder",
    ]);
    expect(textOf(workspace)).toContain('    when: !cel "variables.migrate"\n  - !ref server\n');
  });

  it("writes nothing on save when the entries and logging were opened and not touched", async () => {
    const workspace = applicationWorkspace(APP);
    const root = rootOf(workspace);
    const unchanged = setModuleRootFields(workspace, PATH, root.kind, root.name, root.fields, {
      ...root.fields,
    });
    expect(unchanged).toBe(workspace);
    const adapter = {
      readFile: vi.fn(async () => ""),
      readBytes: vi.fn(async () => new Uint8Array()),
      writeFile: vi.fn(async () => {}),
      listDir: vi.fn(async () => []),
      createDir: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
      rename: vi.fn(async () => {}),
    } satisfies WorkspaceAdapter;
    await saveModuleFromDocuments(unchanged, PATH, adapter);
    expect(adapter.writeFile).not.toHaveBeenCalled();
  });

  it("edits `logging:` through the module root without touching the boot sequence", () => {
    let workspace = applicationWorkspace(APP);
    const root = rootOf(workspace);
    expect(root.fields.logging).toEqual({ level: "info" });
    workspace = setModuleRootFields(workspace, PATH, root.kind, root.name, root.fields, {
      ...root.fields,
      logging: { level: "debug" },
    });
    expect(textOf(workspace)).toBe(APP.replace("level: info", "level: debug"));
  });
});

describe("opening a boot-invoked resource", () => {
  const withInputs = (index: number, target: string, targetNode: string): GraphRow =>
    ({ ...targetRow(index, target, targetNode), inputs: `targets[${index}].inputs` }) as GraphRow;
  const host = { kind: "Telo.Application", name: "App" };
  const targets = [ref("Console.start"), { invoke: ref("Console.writeLine"), inputs: { output: "hi" } }];

  it("opens the arguments of the first step that invokes it", () => {
    const graph = graphOf(
      applicationRoot([targetRow(0, "Console.start", "start"), withInputs(1, "Console.writeLine", "writeLine")]),
      [node("start"), node("writeLine")],
    );
    const entries = bootEntries(targets);
    const markers = bootMarkers(entries, graph);
    const selection = firstInvokedStepArguments(markers.get("writeLine"), host, entries, graph, null);
    expect(selection?.resource).toEqual(host);
    expect(selection?.pointer).toBe("/targets/1/inputs");
  });

  it("labels the arguments chip with the called kind as written, none when unresolved", () => {
    const graph = graphOf(
      applicationRoot([withInputs(0, "Console.writeLine", "writeLine"), withInputs(1, "Console.gone", "gone")]),
      [node("writeLine", { kind: "Self.WriteLine", canonicalKind: "Console.WriteLine", external: true, alias: "Console" })],
    );
    const entries = bootEntries([{ invoke: ref("Console.writeLine"), inputs: {} }]);
    const rows = bootRows(entries, graph);
    expect(bootStepArguments(host, rows.get(0), graph, null)?.calledKind).toBe("Console.WriteLine");
    expect(bootStepArguments(host, withInputs(1, "Console.gone", "gone"), graph, null)?.calledKind).toBeNull();
  });

  it("opens a freshly appended step's arguments with the called kind and its own pointer", () => {
    const writeLine = node("writeLine", { kind: "Self.WriteLine", canonicalKind: "Console.WriteLine", external: true, alias: "Console" });
    const graph = graphOf(applicationRoot([]), [writeLine]);
    const selection = newBootStepArguments(host, 2, writeLine, graph, null);
    expect(selection).toMatchObject({ resource: host, pointer: "/targets/2/inputs", calledKind: "Console.WriteLine" });
    expect(newBootStepArguments(host, 2, undefined, graph, null).calledKind).toBeNull();
  });

  it("leaves a boot step's argument mode to the analyzer, which answers per call", () => {
    const selection = newBootStepArguments(host, 2, undefined, graphOf(applicationRoot([]), []), null);
    expect(selection.celEval).toBeUndefined();
    expect(celEvalModeAtPointer(builtinDocumentSchema("Application") as JsonSchemaProperty, selection.pointer)).toBe("runtime");
  });

  it("names the node a boot step's arguments selection calls", () => {
    const graph = graphOf(
      applicationRoot([targetRow(0, "Console.start", "start"), withInputs(1, "Console.writeLine", "writeLine")]),
      [node("start"), node("writeLine")],
    );
    const entries = bootEntries(targets);
    const selection = firstInvokedStepArguments(bootMarkers(entries, graph).get("writeLine"), host, entries, graph, null);
    expect(bootStepArgumentsNode(selection, host, entries, graph)).toBe("writeLine");
    expect(bootStepArgumentsNode({ ...selection!, pointer: "/targets/0" }, host, entries, graph)).toBeUndefined();
    expect(bootStepArgumentsNode({ ...selection!, resource: { kind: "Console.WriteLine", name: "x" } }, host, entries, graph)).toBeUndefined();
  });

  it("opens nothing for a resource only started by a reference", () => {
    const graph = graphOf(
      applicationRoot([targetRow(0, "Console.start", "start"), withInputs(1, "Console.writeLine", "writeLine")]),
      [node("start"), node("writeLine")],
    );
    const entries = bootEntries(targets);
    const markers = bootMarkers(entries, graph);
    expect(firstInvokedStepArguments(markers.get("start"), host, entries, graph, null)).toBeUndefined();
  });
});
