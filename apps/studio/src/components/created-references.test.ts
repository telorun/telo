import { describe, expect, it } from "vitest";
import { astToResourceManifests, buildResourceDocIndex } from "../loader/ast-ops";
import { buildParsedManifest } from "../loader/parse";
import { normalizePath } from "../loader/paths";
import type { AvailableKind, Workspace } from "../model";
import { parseModuleDocument, serializeModuleDocument } from "../yaml-document";
import { withCreatedReferences } from "./created-references";
import type { RefWrite } from "./views/topology/ref-write";

const APP = "/ws/acme/telo.yaml";

const TEXT = `kind: Telo.Application
metadata:
  name: Acme
`;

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

/** The module's kinds, `Acme.Menu` carrying what its engine answered. */
function kindsWith(newDeclaration?: Record<string, unknown>): Map<string, AvailableKind> {
  return new Map([
    [
      "Acme.Menu",
      {
        fullKind: "Acme.Menu",
        alias: "Acme",
        kindName: "Menu",
        capability: "Telo.Runnable",
        schema: { type: "object" },
        categories: [],
        ...(newDeclaration ? { newDeclaration } : {}),
      },
    ],
  ]);
}

const root = { kind: "Telo.Application", name: "Acme" };
const named: RefWrite = { source: root, concretePath: "targets[0]", target: null, createKind: "Acme.Menu" };
const inline: RefWrite = { ...named, createInline: true };

describe("a create-and-link write", () => {
  it("creates a named resource with its kind's new-declaration members after its name", () => {
    const created = withCreatedReferences(workspaceOf(TEXT), APP, [named], () => "menu", kindsWith({ items: [] }));
    expect(fileOf(created.workspace)).toContain("---\nkind: Acme.Menu\nmetadata:\n  name: menu\nitems: []\n");
    expect(created.writes).toEqual([{ source: root, concretePath: "targets[0]", target: "menu" }]);
  });

  it("writes an inline declaration as its kind followed by its new-declaration members", () => {
    const created = withCreatedReferences(workspaceOf(TEXT), APP, [inline], () => "menu", kindsWith({ items: [] }));
    expect(created.writes[0]!.declaration).toEqual({ kind: "Acme.Menu", items: [] });
    expect(Object.keys(created.writes[0]!.declaration!)).toEqual(["kind", "items"]);
  });

  it("writes no members where the engine gives none", () => {
    const kinds = kindsWith();
    const created = withCreatedReferences(workspaceOf(TEXT), APP, [named], () => "menu", kinds);
    expect(created.workspace.modules.get(APP)!.resources.find((r) => r.name === "menu")!.fields).toEqual({});
    expect(withCreatedReferences(workspaceOf(TEXT), APP, [inline], () => "menu", kinds).writes[0]!.declaration).toEqual({
      kind: "Acme.Menu",
    });
  });
});
