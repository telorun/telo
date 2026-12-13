import { describe, expect, it } from "vitest";
import type { ParsedManifest, Workspace } from "../model";
import {
  astToResourceManifests,
  buildResourceDocIndex,
  rebuildManifestFromDocuments,
  removeResourceViaAst,
} from "./ast-ops";
import { buildParsedManifest } from "./parse";
import { normalizePath } from "./paths";
import { parseModuleDocument } from "../yaml-document";

const parentPath = "/ws/apps/todo/telo.yaml";
const nestedPath = "/ws/apps/todo/tests/telo.yaml";

function application(filePath: string, name: string): ParsedManifest {
  return buildParsedManifest(filePath, [
    { kind: "Telo.Application", metadata: { name } } as never,
  ]);
}

function workspaceWithNestedApp(): Workspace {
  const documents = new Map([
    [normalizePath(parentPath), parseModuleDocument(parentPath, "kind: Telo.Application\nmetadata:\n  name: todo\n")],
    [normalizePath(nestedPath), parseModuleDocument(nestedPath, "kind: Telo.Application\nmetadata:\n  name: todo-tests\n")],
  ]);
  return {
    rootDir: "/ws",
    modules: new Map([
      [parentPath, application(parentPath, "todo")],
      [nestedPath, application(nestedPath, "todo-tests")],
    ]),
    importGraph: new Map(),
    importedBy: new Map(),
    documents,
    resourceDocIndex: new Map(),
  };
}

describe("rebuildManifestFromDocuments — nested module rename", () => {
  it("re-derives a nested module's name from its edited manifest, leaving its parent's name alone", () => {
    const workspace = workspaceWithNestedApp();
    const edited = parseModuleDocument(
      nestedPath,
      "kind: Telo.Application\nmetadata:\n  name: renamed-tests\n",
    );
    const documents = new Map(workspace.documents);
    documents.set(normalizePath(nestedPath), { ...edited, dirty: true });

    const next = rebuildManifestFromDocuments({ ...workspace, documents }, nestedPath);

    expect(next.modules.get(nestedPath)?.metadata.name).toBe("renamed-tests");
    expect(next.modules.get(parentPath)?.metadata.name).toBe("todo");
  });
});

describe("the resource document index after an edit", () => {
  it("locates what follows a removed document, and keeps every other module's entries", () => {
    const a = "/ws/a/telo.yaml";
    const partial = "/ws/a/more.yaml";
    const b = "/ws/b/telo.yaml";
    const resource = (name: string) => `---\nkind: Acme.Job\nmetadata:\n  name: ${name}\n`;
    const documents = new Map([
      [normalizePath(a), parseModuleDocument(a, `kind: Telo.Application\nmetadata:\n  name: A\n${resource("first")}`)],
      [normalizePath(partial), parseModuleDocument(partial, `${resource("second")}${resource("third")}`)],
      [normalizePath(b), parseModuleDocument(b, `kind: Telo.Application\nmetadata:\n  name: B\n${resource("other")}`)],
    ]);
    const modules = new Map([
      [a, buildParsedManifest(a, astToResourceManifests(a, documents, [partial]))],
      [b, buildParsedManifest(b, astToResourceManifests(b, documents, []))],
    ]);
    const workspace: Workspace = {
      rootDir: "/ws",
      modules,
      importGraph: new Map(),
      importedBy: new Map(),
      documents,
      resourceDocIndex: buildResourceDocIndex(modules, documents),
    };

    const next = removeResourceViaAst(workspace, a, "Acme.Job", "second");

    expect(Object.fromEntries(next.resourceDocIndex.get(normalizePath(a))!)).toEqual({
      "Acme.Job::first": { filePath: normalizePath(a), docIndex: 1 },
      "Acme.Job::third": { filePath: normalizePath(partial), docIndex: 0 },
    });
    expect(Object.fromEntries(next.resourceDocIndex.get(normalizePath(b))!)).toEqual({
      "Acme.Job::other": { filePath: normalizePath(b), docIndex: 1 },
    });
  });
});
