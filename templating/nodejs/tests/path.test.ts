/** The `!path` tag: registered beside the others, round-tripped by the YAML tag table, and a chain read as `{ root, path }`. */
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import {
  createDefaultRegistry,
  defaultCustomTags,
  isPathSentinel,
  pathChainOfSource,
} from "../src/index.js";

describe("!path", () => {
  it("is a tag the YAML reader resolves and writes back as written", () => {
    const text = "at: !path row.id\n";
    const doc = parseDocument(text, { customTags: defaultCustomTags() });
    expect(doc.errors).toEqual([]);
    expect(isPathSentinel((doc.toJS() as { at: unknown }).at)).toBe(true);
    expect(doc.toString()).toBe(text);
  });

  it("compiles to its marker and reports nothing itself", () => {
    const engine = createDefaultRegistry().get("path")!;
    const celEnv = undefined as never;
    expect(isPathSentinel(engine.compile("row.id.upperAscii()", { celEnv }))).toBe(true);
    expect(engine.analyze("row.id.upperAscii()", { celEnv })).toEqual({ diagnostics: [], calls: [] });
  });

  it("reads a member chain as its root and path, and nothing else as one", () => {
    expect(pathChainOfSource("row.id")).toEqual({ root: "row", path: ["id"] });
    expect(pathChainOfSource("row.id.upperAscii()")).toBeUndefined();
    expect(pathChainOfSource("row.")).toBeUndefined();
  });
});
