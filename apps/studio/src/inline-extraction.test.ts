import { isRefSentinel, makeTaggedSentinel } from "@telorun/templating";
import { checkName } from "@telorun/analyzer";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { engineModel } from "./components/views/topology/module-graph-view/__tests__/todo-starter";
import { declaredNames, suggestedResourceName } from "./resource-naming";
import { applyInlineExtraction, planInlineExtraction, planReferenceInlining } from "./inline-extraction";
import { astToResourceManifests, buildResourceDocIndex } from "./loader/ast-ops";
import { buildParsedManifest } from "./loader/parse";
import { normalizePath } from "./loader/paths";
import type { Workspace } from "./model";
import { parseModuleDocument, serializeModuleDocument } from "./yaml-document";

const hostFields = {
  port: 8080,
  mounts: [
    { path: "/health", mount: { kind: "Http.Api", routes: [] } },
    {
      path: "/api/todos",
      mount: {
        kind: "Crud.Api",
        plural: "todos",
        model: { kind: "Telo.JsonSchema", schema: { type: "object" } },
      },
    },
  ],
};

describe("planInlineExtraction", () => {
  it("takes the declaration's config, without kind or metadata", () => {
    const plan = planInlineExtraction(hostFields, "/mounts/1/mount", "todos")!;
    expect(plan.kind).toBe("Crud.Api");
    expect(plan.config).toEqual({
      plural: "todos",
      // A nested inline declaration travels verbatim — extracting one level
      // does not flatten what is inside it.
      model: { kind: "Telo.JsonSchema", schema: { type: "object" } },
    });
  });

  it("leaves a reference in the slot", () => {
    const plan = planInlineExtraction(hostFields, "/mounts/1/mount", "todos")!;
    const slot = (plan.hostFields.mounts as { mount: unknown }[])[1].mount;
    expect(isRefSentinel(slot)).toBe(true);
    expect((slot as { source: string }).source).toBe("todos");
  });

  it("touches nothing else in the host", () => {
    const plan = planInlineExtraction(hostFields, "/mounts/1/mount", "todos")!;
    const mounts = plan.hostFields.mounts as { path: string; mount: unknown }[];
    expect(plan.hostFields.port).toBe(8080);
    expect(mounts[0]).toBe(hostFields.mounts[0]);
    expect(mounts[1].path).toBe("/api/todos");
    // The original is untouched — the caller diffs against it to write the AST.
    expect(hostFields.mounts[1].mount).toEqual({
      kind: "Crud.Api",
      plural: "todos",
      model: { kind: "Telo.JsonSchema", schema: { type: "object" } },
    });
  });

  it("refuses a slot holding a reference rather than a declaration", () => {
    const written = { mounts: [{ mount: makeTaggedSentinel("ref", "api") }] };
    expect(planInlineExtraction(written, "/mounts/0/mount", "api2")).toBeNull();
    const resolved = { mounts: [{ mount: { __ref: true, kind: "Http.Api", name: "api" } }] };
    expect(planInlineExtraction(resolved, "/mounts/0/mount", "api2")).toBeNull();
  });

  it("refuses a pointer that names nothing", () => {
    expect(planInlineExtraction(hostFields, "/mounts/9/mount", "x")).toBeNull();
  });
});

const referencingHost = {
  port: 8080,
  mounts: [
    { path: "/health", mount: { kind: "Http.Api", routes: [] } },
    { path: "/api/todos", mount: makeTaggedSentinel("ref", "todos") },
  ],
};

const todos = {
  kind: "Crud.Api",
  name: "todos",
  fields: {
    plural: "todos",
    connection: makeTaggedSentinel("ref", "db"),
  },
};

describe("planReferenceInlining", () => {
  it("writes the declaration into the slot, under its own kind", () => {
    const plan = planReferenceInlining(referencingHost, "/mounts/1/mount", todos)!;
    const mounts = plan.hostFields.mounts as { mount: unknown }[];
    expect(mounts[1].mount).toEqual({
      kind: "Crud.Api",
      plural: "todos",
      // A reference the moved resource holds is carried, not resolved — moving
      // a declaration is not the same as flattening what it points at.
      connection: makeTaggedSentinel("ref", "db"),
    });
  });

  it("drops the name — the slot is where it lives now", () => {
    const plan = planReferenceInlining(referencingHost, "/mounts/1/mount", todos)!;
    const mounts = plan.hostFields.mounts as { mount: Record<string, unknown> }[];
    expect(mounts[1].mount.name).toBeUndefined();
  });

  it("touches nothing else in the host", () => {
    const plan = planReferenceInlining(referencingHost, "/mounts/1/mount", todos)!;
    const mounts = plan.hostFields.mounts as { path: string; mount: unknown }[];
    expect(plan.hostFields.port).toBe(8080);
    expect(mounts[0]).toBe(referencingHost.mounts[0]);
    expect(mounts[1].path).toBe("/api/todos");
    expect(referencingHost.mounts[1].mount).toEqual(makeTaggedSentinel("ref", "todos"));
  });

  it("refuses a slot that names a different resource", () => {
    expect(planReferenceInlining(referencingHost, "/mounts/1/mount", { ...todos, name: "other" }))
      .toBeNull();
  });

  it("refuses a slot holding a declaration rather than a reference", () => {
    expect(planReferenceInlining(referencingHost, "/mounts/0/mount", todos)).toBeNull();
  });

  it("round-trips with an extraction", () => {
    const extracted = planInlineExtraction(hostFields, "/mounts/1/mount", "todos")!;
    const folded = planReferenceInlining(extracted.hostFields, "/mounts/1/mount", {
      kind: extracted.kind,
      name: "todos",
      fields: extracted.config,
    })!;
    expect(folded.hostFields).toEqual(hostFields);
  });
});

const APP = "/ws/acme/telo.yaml";

/** A workspace holding one module file, as the editor loads it. */
function workspaceOf(text: string): Workspace {
  const documents = new Map([[normalizePath(APP), parseModuleDocument(APP, text)]]);
  const modules = new Map([[APP, buildParsedManifest(APP, astToResourceManifests(APP, documents, []))]]);
  return {
    rootDir: "/ws",
    modules,
    importGraph: new Map(),
    importedBy: new Map(),
    documents,
    resourceDocIndex: buildResourceDocIndex(modules, documents),
  };
}

const fileOf = (workspace: Workspace): string =>
  serializeModuleDocument(workspace.documents.get(normalizePath(APP))!.loaded.documents);

const module = `kind: Telo.Application
metadata:
  name: Acme
targets:
  - !ref main
---
kind: Acme.Sequence
metadata:
  name: main
steps:
  - name: load
    invoke:
      kind: Acme.Request
      url: https://acme.test/users
---
kind: Acme.Server
metadata:
  name: other
`;

describe("applyInlineExtraction", () => {
  it("writes the document right after its host, in its host's file, and the reference in the slot", () => {
    const applied = applyInlineExtraction(workspaceOf(module), APP, { kind: "Acme.Sequence", name: "main" }, "/steps/0/invoke", "fetchUser");
    expect("workspace" in applied && fileOf(applied.workspace)).toBe(`---
kind: Telo.Application
metadata:
  name: Acme
targets:
  - !ref main

---
kind: Acme.Sequence
metadata:
  name: main
steps:
  - name: load
    invoke: !ref fetchUser

---
kind: Acme.Request
metadata:
  name: fetchUser
url: https://acme.test/users

---
kind: Acme.Server
metadata:
  name: other
`);
  });

  it("fills the site the card was dropped on in the same workspace", () => {
    const applied = applyInlineExtraction(
      workspaceOf(module),
      APP,
      { kind: "Acme.Sequence", name: "main" },
      "/steps/0/invoke",
      "server",
      { source: { kind: "Telo.Application", name: "Acme" }, concretePath: "targets[1]" },
    );
    const file = "workspace" in applied ? fileOf(applied.workspace) : "";
    expect(file).toContain("targets:\n  - !ref main\n  - !ref server\n");
    expect(file).toContain("invoke: !ref server\n");
    expect(file).toContain("kind: Acme.Request\nmetadata:\n  name: server\n");
  });
});

describe("the proposed name of an extracted starter card", () => {
  const todo = readFileSync(resolve(process.cwd(), "../../starters/apps/todo/telo.yaml"), "utf8")
    .replace("pages: [", "other: { kind: Ui.DesignTokens }\npages: [");

  it("is written as a valid resource, and the next extraction proposes the next suffix", async () => {
    let workspace = workspaceOf(todo);
    const propose = () =>
      suggestedResourceName("Ui.DesignTokens", "Telo.Provider", declaredNames(workspace.modules.get(APP)!));
    const host = { kind: "UiReact.App", name: "ui" };

    const first = propose();
    expect(first).toBe("designTokens");

    const applied = applyInlineExtraction(workspace, APP, host, "/tokens", first);
    if (!("workspace" in applied)) throw new Error(applied.refused);
    workspace = applied.workspace;
    expect(workspace.modules.get(APP)!.resources.some((r) => r.name === first && r.kind === "Ui.DesignTokens")).toBe(true);

    // The real analyzer, over the starter's checkout with the written app text.
    const { diagnostics } = await engineModel(fileOf(workspace));
    const aboutName = diagnostics.filter(
      (d) => (d.data as { resource?: { name?: string } } | undefined)?.resource?.name === first,
    );
    expect(aboutName).toEqual([]);

    const second = propose();
    expect(second).toBe("designTokens1");
    expect("workspace" in applyInlineExtraction(workspace, APP, host, "/other", second)).toBe(true);
  }, 120000);
});
