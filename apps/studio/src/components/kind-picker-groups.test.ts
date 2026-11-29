import { describe, expect, it } from "vitest";
import type { AvailableKind } from "../model";
import { categoryLabels, filterByCategory, groupKinds, searchKinds } from "./kind-picker-groups";

function kind(
  fullKind: string,
  options: { capability?: string; description?: string; categories?: string[] } = {},
): AvailableKind {
  const [alias, kindName] = fullKind.split(".");
  return {
    fullKind,
    alias,
    kindName,
    capability: options.capability ?? "Telo.Provider",
    schema: {},
    categories: options.categories ?? [],
    description: options.description,
  };
}

describe("groupKinds", () => {
  it("groups by import alias, entry points before the rest of a group", () => {
    const groups = groupKinds([
      kind("Run.Sequence", { capability: "Telo.Invocable" }),
      kind("Http.Api", { capability: "Telo.Mount" }),
      kind("Run.Loop", { capability: "Telo.Runnable" }),
      kind("Http.Server", { capability: "Telo.Service" }),
      kind("Run.Alpha", { capability: "Telo.Invocable" }),
    ]);

    expect(groups.map((g) => g.alias)).toEqual(["Http", "Run"]);
    expect(groups[0].kinds.map((k) => k.fullKind)).toEqual(["Http.Server", "Http.Api"]);
    expect(groups[1].kinds.map((k) => k.fullKind)).toEqual(["Run.Loop", "Run.Alpha", "Run.Sequence"]);
  });
});

describe("searchKinds", () => {
  it("matches every word against the kind and its description", () => {
    const kinds = [
      kind("Http.Server", { description: "Listens for HTTP requests" }),
      kind("Sql.Query", { description: "Runs a statement" }),
    ];
    expect(searchKinds(kinds, "listens http").map((k) => k.fullKind)).toEqual(["Http.Server"]);
    expect(searchKinds(kinds, "sql").map((k) => k.fullKind)).toEqual(["Sql.Query"]);
    expect(searchKinds(kinds, "  ")).toEqual(kinds);
  });
});

describe("categoryLabels", () => {
  it("offers each declared label once, case-insensitively, first spelling winning", () => {
    const labels = categoryLabels([
      kind("Ai.Model", { categories: ["AI"] }),
      kind("Embedding.Model", { categories: ["ai", "Storage"] }),
    ]);

    expect(labels).toEqual(["AI", "Storage"]);
  });
});

describe("filterByCategory", () => {
  it("matches a chip against differently-cased labels, and passes everything through when unset", () => {
    const kinds = [
      kind("Ai.Model", { categories: ["AI"] }),
      kind("Embedding.Model", { categories: ["ai"] }),
      kind("Run.Sequence", { categories: ["Compute"] }),
    ];

    expect(filterByCategory(kinds, "AI").map((k) => k.fullKind)).toEqual([
      "Ai.Model",
      "Embedding.Model",
    ]);
    expect(filterByCategory(kinds, null)).toHaveLength(3);
  });
});
