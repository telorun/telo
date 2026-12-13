import type { GraphNode } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import type { RefResolver } from "../../../resource-schema-form/ref-candidates";
import { appendHandleId, bodyHandleId } from "./graph-nodes";
import { appendedIndex, appendSite, appendSiteOfHandle, bodyAppendArray } from "./append-site";
import { spellingFor } from "./wire";

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "x.Kind", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const resolver: RefResolver = {
  acceptedKindsForRef: (target) =>
    target === "Telo.Runnable"
      ? new Set(["x.Job"])
      : target === "Telo.Executable"
        ? new Set(["x.Job", "x.Handler"])
        : undefined,
  resolveKind: (kind) => kind,
};

const root = node("app", {
  root: true,
  kind: "Telo.Application",
  rowArrays: [{ field: "targets", kind: "target" }],
  ports: [
    {
      slot: "targets[]",
      refs: ["Telo.Runnable"],
      capabilities: [],
      array: true,
      class: "flow",
      slots: [],
      rowOwned: true,
      addPath: "targets[2]",
      addAlternatives: [{ path: "targets[2].invoke", refs: ["Telo.Executable"] }],
    },
  ],
});
const written = { targets: ["a", "b"] };

describe("where a dropped resource lands in the Targets list", () => {
  const site = appendSiteOfHandle(root, appendHandleId("targets"), { fields: written })!;

  it("is a bare entry for what the list starts, an invoke step for what it only calls", () => {
    expect(site.spellings).toEqual([
      { concretePath: "targets[2]", refs: ["Telo.Runnable"] },
      { concretePath: "targets[2].invoke", refs: ["Telo.Executable"] },
    ]);
    expect(spellingFor(site, { kind: "x.Job" }, resolver)?.concretePath).toBe("targets[2]");
    expect(spellingFor(site, { kind: "x.Handler" }, resolver)?.concretePath).toBe("targets[2].invoke");
    expect(appendedIndex("targets[2].invoke")).toBe(2);
  });

  it("is the same site whether the drag starts on the node's body or its handle", () => {
    const context = { fields: written };
    expect(bodyAppendArray(root, context)).toBe("targets");
    expect(appendSiteOfHandle(root, bodyHandleId("targets"), context)).toEqual(site);
  });

  it("refuses a resource neither spelling accepts, the same answer a drag from its socket needs", () => {
    expect(spellingFor(site, { kind: "x.Other" }, resolver)).toBeUndefined();
  });

  it("lands after the entries written now, not after the ones the graph last saw", () => {
    const grown = appendSite(root, "targets", { fields: { targets: ["a", "b", "c"] } });
    expect(grown?.spellings.map((spelling) => spelling.concretePath)).toEqual(["targets[3]", "targets[3].invoke"]);
  });
});

describe("which lists take a dropped resource", () => {
  const page = node("page", {
    rowArrays: [{ field: "children", kind: "entry" }],
    ports: [
      {
        slot: "children[].query",
        refs: ["Acme.Query"],
        capabilities: [],
        array: true,
        class: "flow",
        slots: [],
        rowOwned: true,
        addPath: "children[1].query",
        addMembers: [
          { path: "children[1].type", value: "query" },
          { path: "children[1].content", value: [] },
        ],
      },
    ],
  });

  it("writes a tagged entry's members before its reference, at the entry it lands in", () => {
    expect(appendSite(page, "children", { fields: { children: [{}, {}] } })?.spellings).toEqual([
      {
        concretePath: "children[2].query",
        refs: ["Acme.Query"],
        members: [
          { path: "children[2].type", value: "query" },
          { path: "children[2].content", value: [] },
        ],
      },
    ]);
  });

  it("appends a step, named, to a step list at the site the engine states for it", () => {
    const sequence = node("main", {
      rowArrays: [{ field: "steps", kind: "step" }],
      ports: [
        {
          slot: "steps[].invoke",
          refs: ["Telo.Executable"],
          capabilities: [],
          array: true,
          class: "flow",
          slots: [],
          rowOwned: true,
          addPath: "steps[1].invoke",
          addMembers: [{ path: "steps[1].name", value: "step2" }],
        },
      ],
    });
    expect(appendSite(sequence, "steps", { fields: { steps: [{ name: "first", value: 1 }] } })?.spellings).toEqual([
      { concretePath: "steps[1].invoke", refs: ["Telo.Executable"], members: [{ path: "steps[1].name", value: "step2" }] },
    ]);
  });

  it("has none for a list nothing can be dispatched from", () => {
    const plain = node("plain", { rowArrays: [{ field: "items", kind: "entry" }] });
    expect(appendSite(plain, "items", { fields: {} })).toBeNull();
  });

  describe("a Library's exports", () => {
    const library = node("lib", {
      root: true,
      rowArrays: [
        { field: "exports.kinds", kind: "export", names: "kind" },
        { field: "exports.resources", kind: "export", names: "resource" },
        { field: "exports.browser", kind: "export" },
      ],
    });
    const fields = { exports: { resources: ["db"] } };

    it("appends a plain name to the instances, beyond the entries it holds", () => {
      expect(appendSite(library, "exports.resources", { fields })).toMatchObject({
        anchor: "exports.resources[1]",
        spellings: [{ concretePath: "exports.resources[1]", refs: [] }],
        appends: true,
        plain: true,
      });
    });

    it("resolves a body drag to the instances, the one list that takes an append", () => {
      expect(bodyAppendArray(library, { fields })).toBe("exports.resources");
      expect(appendSiteOfHandle(library, bodyHandleId("exports.resources"), { fields })).toEqual(
        appendSite(library, "exports.resources", { fields }),
      );
    });

    it("has no site for kinds, which are added by name, nor for browser entries", () => {
      expect(appendSite(library, "exports.kinds", { fields })).toBeNull();
      expect(appendSite(library, "exports.browser", { fields })).toBeNull();
    });

    it("reads the list off its field where an older engine states no `names`", () => {
      const older = node("lib", { root: true, rowArrays: [{ field: "exports.resources", kind: "export" }] });
      expect(appendSite(older, "exports.resources", { fields: {} })?.plain).toBe(true);
    });
  });
});
