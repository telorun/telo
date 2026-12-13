import type { GraphEdge, GraphNode, ModuleGraph } from "@telorun/analyzer";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { moveResourceFieldItem, rebuildManifestFromDocuments, setResourceFields } from "../../../../loader";
import type { ParsedManifest, ParsedResource, Workspace } from "../../../../model";
import { parseModuleDocument } from "../../../../yaml-document";
import {
  bodyPointer,
  entryAddress,
  entryAt,
  entryPointer,
  entryRefWrites,
  extractedEntries,
  rootPointer,
  templateBody,
  TemplateWriteRefused,
  withBootSequence,
  withCreatedEntries,
  withEntryFields,
  withExtractedAt,
  withExtractedEntry,
  writesFields,
  type BodyExtraction,
} from "./template-body";

const PATH = "/ws/blue/telo.yaml";

const LIBRARY = [
  "kind: Telo.Library",
  "metadata:",
  "  name: Blue",
  "---",
  "kind: Telo.Definition",
  "metadata:",
  "  name: App",
  "capability: Telo.Runnable",
  "resources:",
  "  # the poller",
  "  - kind: Self.Poller",
  "    metadata: { name: poller }",
  "    job: !ref job",
  "  - kind: Self.Job",
  "    metadata: { name: job }",
  "run: !ref poller",
  "",
].join("\n");

function libraryWorkspace(text: string): Workspace {
  const manifest: ParsedManifest = {
    filePath: PATH,
    kind: "Library",
    metadata: { name: "Blue" },
    imports: [],
    resources: [],
  };
  return rebuildManifestFromDocuments(
    {
      rootDir: "/ws",
      modules: new Map([[PATH, manifest]]),
      importGraph: new Map(),
      importedBy: new Map(),
      documents: new Map([[PATH, parseModuleDocument(PATH, text)]]),
      resourceDocIndex: new Map(),
    },
    PATH,
  );
}

const definitionOf = (workspace: Workspace): ParsedResource =>
  workspace.modules.get(PATH)!.resources.find((r) => r.kind === "Telo.Definition")!;
const textOf = (workspace: Workspace) =>
  workspace.documents.get(PATH)!.loaded.documents[1].toString();
const ref = (name: string) => makeTaggedSentinel("ref", name);

describe("a template body's boot sequence", () => {
  it("reads a lone `run:` as one entry, and writes a second one as `targets:` in its place", () => {
    const workspace = libraryWorkspace(LIBRARY);
    const definition = definitionOf(workspace);
    const body = templateBody(definition);
    expect(body.bootRoot.fields.targets).toEqual([ref("poller")]);

    const next = withBootSequence(body, [...(body.bootRoot.fields.targets as unknown[]), ref("job")]);
    const written = setResourceFields(workspace, PATH, "Telo.Definition", "App", definition.fields, next);
    expect(textOf(written)).not.toContain("run:");
    expect(textOf(written)).toMatch(/targets:\n {2}- !ref poller\n {2}- !ref job\n$/);

    expect(withBootSequence(body, [])).not.toHaveProperty("run");
    expect(withBootSequence(body, [])).not.toHaveProperty("targets");
  });
});

describe("an edit to a template entry", () => {
  const body = templateBody(definitionOf(libraryWorkspace(LIBRARY)));

  it("lands at the entry's place in `resources:`, keeping its kind and name", () => {
    expect(body.entries.map((e) => [e.kind, e.name])).toEqual([
      ["Self.Poller", "poller"],
      ["Self.Job", "job"],
    ]);
    const next = withEntryFields(body, entryAddress(body, "poller"), {
      job: ref("job"),
      interval: "1s",
    });
    expect((next.resources as unknown[])[0]).toEqual({
      kind: "Self.Poller",
      metadata: { name: "poller" },
      job: ref("job"),
      interval: "1s",
    });
    expect(entryPointer(entryAddress(body, "job"), "/steps/0")).toBe("/resources/1/steps/0");
    expect(entryAt(body, "/resources/1/steps/0")).toEqual({ kind: "Self.Job", name: "job" });
    expect(
      entryRefWrites(body, [
        { source: { kind: "Self.Poller", name: "poller" }, concretePath: "job", target: null },
      ]),
    ).toEqual([
      { source: { kind: "Telo.Definition", name: "App" }, concretePath: "resources[0].job", target: null },
    ]);
  });

  it("lands what a write is written with at the entry, beside its reference", () => {
    expect(
      entryRefWrites(body, [
        {
          source: { kind: "Self.Poller", name: "poller" },
          concretePath: "items[0].page",
          target: "job",
          members: [{ path: "items[0].type", value: "page" }],
        },
      ]),
    ).toEqual([
      {
        source: { kind: "Telo.Definition", name: "App" },
        concretePath: "resources[0].items[0].page",
        target: "job",
        members: [{ path: "resources[0].items[0].type", value: "page" }],
      },
    ]);
  });

  it("lands an extracted entry's writes where its declaration is written", () => {
    const inline = templateBody(
      definitionOf(
        libraryWorkspace(
          LIBRARY.replace("    job: !ref job\n", "    job:\n      kind: Self.Job\n      retries: 1\n"),
        ),
      ),
      [{ name: "poller_job", parent: "poller", site: "job" }],
    );
    expect(inline.entries.find((e) => e.name === "poller_job")).toEqual({
      kind: "Self.Job",
      name: "poller_job",
      fields: { retries: 1 },
    });
    const address = entryAddress(inline, "poller_job");
    expect(entryPointer(address, "/retries")).toBe("/resources/0/job/retries");
    expect((withEntryFields(inline, address, { retries: 2 }).resources as unknown[])[0]).toEqual({
      kind: "Self.Poller",
      metadata: { name: "poller" },
      job: { kind: "Self.Job", retries: 2 },
    });
    expect(
      entryRefWrites(inline, [
        { source: { kind: "Self.Job", name: "poller_job" }, concretePath: "next", target: "job" },
      ])[0]!.concretePath,
    ).toBe("resources[0].job.next");
  });

  it("refuses a write to a name the body declares twice, naming both places", () => {
    const twice = templateBody(
      definitionOf(
        libraryWorkspace(
          LIBRARY.replace("  - kind: Self.Job\n    metadata: { name: job }\n", [
            "  - kind: Self.Job",
            "    metadata: { name: job }",
            "  - kind: Self.Poller",
            "    metadata: { name: job }",
            "",
          ].join("\n")),
        ),
      ),
    );
    const write = () =>
      entryRefWrites(twice, [
        { source: { kind: "Self.Poller", name: "job" }, concretePath: "job", target: null },
      ]);
    expect(write).toThrow(TemplateWriteRefused);
    expect(write).toThrow("'job' names 2 entries of 'App' (resources[1], resources[2])");
    expect(() => entryAddress(twice, "job")).toThrow(TemplateWriteRefused);
  });

  it("creates what a slot asks for as a sibling entry, in the same write", () => {
    const next = withCreatedEntries(
      body,
      [{ source: { kind: "Self.Poller", name: "poller" }, concretePath: "job", target: null, createKind: "Self.Job" }],
      (kind, taken) => (taken.includes("job") ? "job2" : "job"),
      () => ({}),
    );
    expect(next.resources).toEqual([
      { kind: "Self.Poller", metadata: { name: "poller" }, job: ref("job2") },
      { kind: "Self.Job", metadata: { name: "job" } },
      { kind: "Self.Job", metadata: { name: "job2" } },
    ]);
  });

  it("writes a created entry with what a new declaration of its kind is written with", () => {
    const next = withCreatedEntries(
      body,
      [{ source: { kind: "Self.Poller", name: "poller" }, concretePath: "job", target: null, createKind: "Self.Job" }],
      () => "job2",
      (kind) => (kind === "Self.Job" ? { steps: [] } : {}),
    );
    expect((next.resources as unknown[]).at(-1)).toEqual({ kind: "Self.Job", metadata: { name: "job2" }, steps: [] });
  });
});

describe("a write to a template's root", () => {
  const root = { kind: "Telo.Application", name: "Blue" };
  const isRoot = (source: { kind: string; name: string }) => source.kind === root.kind && source.name === root.name;

  it("lands at the definition's own field", () => {
    const body = templateBody(definitionOf(libraryWorkspace(LIBRARY.replace("run: !ref poller", "invoke: !ref poller"))));
    const writes = [
      { source: root, concretePath: "invoke", target: "job" },
      { source: root, concretePath: "invoke", target: null },
    ];
    expect(writesFields(body, writes, isRoot)).toBe(false);
    expect(entryRefWrites(body, writes, isRoot)).toEqual([
      { source: { kind: "Telo.Definition", name: "App" }, concretePath: "invoke", target: "job" },
      { source: { kind: "Telo.Definition", name: "App" }, concretePath: "invoke", target: null },
    ]);
  });

  it("turns a lone `run:` into the sequence it stands for, emptied by taking its entry out", () => {
    const body = templateBody(definitionOf(libraryWorkspace(LIBRARY)));
    const append = [{ source: root, concretePath: "targets[1]", target: "job" }];
    expect(writesFields(body, append, isRoot)).toBe(true);
    const appended = withCreatedEntries(body, append, () => "unused", () => ({}), isRoot);
    expect(appended).not.toHaveProperty("run");
    expect(appended.targets).toEqual([ref("poller"), ref("job")]);
    const emptied = withCreatedEntries(body, [{ source: root, concretePath: "targets[0]", target: null }], () => "unused", () => ({}), isRoot);
    expect(emptied).not.toHaveProperty("targets");
    expect(emptied).not.toHaveProperty("run");
    expect(rootPointer(body, "/targets")).toBe("/run");
    expect(rootPointer(body, "/targets/0")).toBe("/run");
  });
});

describe("the entries a body's graph extracted", () => {
  const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
    ({ id, kind: "Self.Job", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

  it("lists a declaration the loader extracted, never one read where it is written", () => {
    const poller = node("poller", {
      kind: "Self.Poller",
      ports: [
        {
          slot: "job",
          refs: [],
          capabilities: [],
          array: false,
          class: "flow",
          slots: [{ path: "job", target: "poller_job", targetNode: "poller_job" }],
          acceptsInline: true,
        },
        {
          slot: "next",
          refs: [],
          capabilities: [],
          array: false,
          class: "flow",
          slots: [{ path: "next", inline: true, targetNode: "poller#inline:next" }],
          acceptsInline: true,
        },
      ],
    });
    const extracted = node("poller_job", { ownership: "inline", owner: "poller", ownerSite: "job" });
    const written = node("poller#inline:next", { name: "", ownership: "inline", owner: "poller", ownerSite: "next" });
    const nodes = [poller, extracted, written];
    const edges = [
      { id: "e", from: "poller", to: "poller_job", toName: "poller_job", class: "flow", use: ["call"], slot: "job", path: "job" },
    ] as GraphEdge[];
    const graph = {
      nodes,
      edges,
      regions: [],
      kinds: [],
      nodeById: (id: string) => nodes.find((n) => n.id === id),
      edgesFrom: (id: string) => edges.filter((e) => e.from === id),
      edgesTo: (id: string) => edges.filter((e) => e.to === id),
    } as unknown as ModuleGraph;
    expect(extractedEntries(graph)).toEqual([{ name: "poller_job", parent: "poller", site: "job" }]);
  });
});

describe("a card extracted on a template's canvas", () => {
  const root = { kind: "Telo.Application", name: "Blue" };
  const isRoot = (source: { kind: string; name: string }) => source.kind === root.kind && source.name === root.name;
  const poller = { kind: "Self.Poller", name: "poller" };
  const SOURCE = LIBRARY.replace("    job: !ref job\n", "    job:\n      kind: Self.Job\n      retries: 1\n").replace(
    "run: !ref poller",
    "targets:\n  - !ref poller",
  );

  /** The write as the editor applies it: the fields, then the appended entry moved into place. */
  function applied(workspace: Workspace, extraction: BodyExtraction): string {
    const written = setResourceFields(workspace, PATH, "Telo.Definition", "App", definitionOf(workspace).fields, extraction.fields);
    const { place } = extraction;
    return textOf(place ? moveResourceFieldItem(written, PATH, "Telo.Definition", "App", place.pointer, place.toIndex) : written);
  }

  it("becomes one named entry right after its host's, the slot a reference to it", () => {
    const workspace = libraryWorkspace(SOURCE);
    const extraction = withExtractedEntry(templateBody(definitionOf(workspace)), poller, "/job", "retrying", isRoot, []);
    expect(applied(workspace, extraction)).toBe(
      [
        "---",
        "kind: Telo.Definition",
        "metadata:",
        "  name: App",
        "capability: Telo.Runnable",
        "resources:",
        "  # the poller",
        "  - kind: Self.Poller",
        "    metadata: { name: poller }",
        "    job: !ref retrying",
        "  - kind: Self.Job",
        "    metadata:",
        "      name: retrying",
        "    retries: 1",
        "  - kind: Self.Job",
        "    metadata: { name: job }",
        "targets:",
        "  - !ref poller",
        "",
      ].join("\n"),
    );
  });

  it("opened in the detail panel, is the same write: an entry after its host, not a document", () => {
    const workspace = libraryWorkspace(SOURCE);
    const body = templateBody(definitionOf(workspace));
    const extraction = withExtractedAt(body, "/resources/0/job", "retrying", isRoot, []);
    expect(extraction).toEqual(withExtractedEntry(body, poller, "/job", "retrying", isRoot, []));
    expect(extraction.place).toEqual({ pointer: "/resources/2", toIndex: 1 });
    expect(() => withExtractedAt(body, "/resources/0/job", "job", isRoot, [])).toThrow(
      "'job' is already declared in this module.",
    );
  });

  it("dropped on the Targets node, is appended there too", () => {
    const workspace = libraryWorkspace(SOURCE);
    const fill = { source: root, concretePath: "targets[1]", target: "retrying" };
    const extraction = withExtractedEntry(templateBody(definitionOf(workspace)), poller, "/job", "retrying", isRoot, [], fill);
    expect(applied(workspace, extraction)).toMatch(/targets:\n {2}- !ref poller\n {2}- !ref retrying\n$/);
  });

  it("refuses a name the body declares, or one shadowing a module resource it reads", () => {
    const body = templateBody(definitionOf(libraryWorkspace(SOURCE)));
    for (const name of ["job", "shared"]) {
      const extract = () => withExtractedEntry(body, poller, "/job", name, isRoot, ["shared"]);
      expect(extract).toThrow(TemplateWriteRefused);
      expect(extract).toThrow(`'${name}' is already declared in this module.`);
    }
  });
});

describe("a reorder on a template's canvas", () => {
  it("is one move inside the entry, in the definition", () => {
    const workspace = libraryWorkspace(
      LIBRARY.replace("    job: !ref job\n", "    jobs:\n      - !ref job # first\n      - !ref other\n"),
    );
    const body = templateBody(definitionOf(workspace));
    const pointer = bodyPointer(body, { kind: "Self.Poller", name: "poller" }, "/jobs/1", () => false);
    expect(pointer).toBe("/resources/0/jobs/1");
    const moved = moveResourceFieldItem(workspace, PATH, "Telo.Definition", "App", pointer, 0);
    expect(textOf(moved)).toContain("    jobs:\n      - !ref other\n      - !ref job # first\n");
  });
});
