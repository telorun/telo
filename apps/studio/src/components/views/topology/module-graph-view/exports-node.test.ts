import type { GraphKind, GraphNode, GraphRow, GraphRowArray, ModuleGraph } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import {
  browserEntrySelection,
  exportableNodes,
  exportName,
  exportNames,
  exportRefusal,
  exportTitles,
  kindOfEntry,
  reservedExportNames,
  unexportedKinds,
} from "./exports-node";

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "x.Kind", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const exportRow = (array: string, index: number, name: string): GraphRow =>
  ({ id: `${array}${index}`, kind: "export", name, path: `${array}[${index}]`, array, index, depth: 0 }) as GraphRow;

const kind = (name: string, over: Partial<GraphKind> = {}): GraphKind =>
  ({ id: `lib.${name}`, name, abstract: false, instances: [], template: false, own: true, ...over }) as GraphKind;

const schema = {
  properties: {
    exports: {
      title: "Public surface",
      type: "object",
      properties: {
        kinds: { title: "Types you hand out" },
        resources: { title: "Instances", items: { type: "string", not: { enum: ["variables", "secrets"] } } },
        browser: { title: "Pages" },
      },
    },
  },
};

describe("what an export list names", () => {
  it("is what the engine states, and the field's own name where it states nothing", () => {
    const array = (field: string, names?: GraphRowArray["names"]): GraphRowArray => ({
      field,
      kind: "export",
      ...(names ? { names } : {}),
    });
    expect(exportNames(array("exports.kinds", "kind"))).toBe("kind");
    expect(exportNames(array("exports.kinds"))).toBe("kind");
    expect(exportNames(array("exports.resources"))).toBe("resource");
    expect(exportNames(array("exports.browser"))).toBeUndefined();
    expect(exportNames({ field: "targets", kind: "target" })).toBeUndefined();
  });

  it("is titled by the schema, with a fallback", () => {
    expect(exportTitles(schema)).toEqual({
      node: "Public surface",
      kinds: "Types you hand out",
      resources: "Instances",
      browser: "Pages",
    });
    expect(exportTitles(undefined)).toEqual({
      node: "Exports",
      kinds: "Kinds",
      resources: "Resources",
      browser: "Browser entries",
    });
  });
});

describe("which resources may be exported", () => {
  const db = node("db");
  const imported = node("cache", { external: true, alias: "Store" });
  const inline = node("handler", { ownership: "inline" });
  const reserved = reservedExportNames(schema);

  it("spells an imported instance with its alias and a local one bare", () => {
    expect(exportName(db)).toBe("db");
    expect(exportName(imported)).toBe("Store.cache");
  });

  it("reads the names the list refuses off its schema", () => {
    expect(reserved).toEqual(["variables", "secrets"]);
  });

  it("refuses one already exported, one owned by another box, and a reserved name", () => {
    expect(exportRefusal(db, new Set(["db"]), reserved)).toBe("db is already exported.");
    expect(exportRefusal(imported, new Set(["Store.cache"]), reserved)).toBe("Store.cache is already exported.");
    expect(exportRefusal(inline, new Set(), reserved)).toMatch(/declared inside another resource/);
    expect(exportRefusal(node("secrets"), new Set(), reserved)).toBe("'secrets' cannot be exported.");
    expect(exportRefusal(db, new Set(), reserved)).toBeUndefined();
  });

  it("offers what is not exported yet, imported instances by their alias", () => {
    const graph = { nodes: [node("lib", { root: true }), db, imported, inline] } as unknown as ModuleGraph;
    expect(exportableNodes(graph, new Set(["db"]), reserved).map(exportName)).toEqual(["Store.cache"]);
  });
});

describe("the kinds an export list names", () => {
  const root = node("lib", { root: true, rows: [exportRow("exports.kinds", 0, "Store")] });
  const graph = {
    root,
    nodes: [root],
    kinds: [
      kind("Store"),
      kind("Connection"),
      kind("Entry", { id: "Telo.Entry", module: "Telo", own: false, builtin: true }),
      kind("Entry", { id: "cache.Entry", own: false }),
    ],
  } as unknown as ModuleGraph;

  it("offers the module's own kinds that no entry names", () => {
    expect(unexportedKinds(graph)).toEqual(["Connection"]);
  });

  it("finds the kind an entry names, by its own name or an alias-qualified one, never a built-in of that name", () => {
    expect(kindOfEntry(graph, "Store")).toBe("lib.Store");
    expect(kindOfEntry(graph, "Cache.Entry")).toBe("cache.Entry");
    expect(kindOfEntry(graph, "Missing")).toBeUndefined();
  });
});

describe("a browser entry", () => {
  it("opens in the YAML pane, at its own place", () => {
    expect(browserEntrySelection({ kind: "Telo.Library", name: "lib" }, 2, schema)).toMatchObject({
      pointer: "/exports/browser/2",
      yaml: true,
    });
  });
});
