import { describe, expect, it } from "vitest";
import { walkCelExpressions } from "../src/cel/walk.js";
import { makeTaggedSentinel } from "../src/sentinel.js";

type Emit = [source: string, path: string, engine: string];

function collect(value: unknown): Emit[] {
  const out: Emit[] = [];
  walkCelExpressions(value, "", (source, path, engine) => out.push([source, path, engine]));
  return out;
}

describe("walkCelExpressions", () => {
  it("never reads a plain string as an expression", () => {
    expect(collect({ greeting: "Hello ${{ variables.name }}!" })).toEqual([]);
  });

  it("recurses into arrays with [N] index segments in the path", () => {
    const value = { steps: [{ x: makeTaggedSentinel("cel", "a") }, { x: makeTaggedSentinel("cel", "b") }] };
    expect(collect(value)).toEqual([
      ["a", "steps[0].x", "cel"],
      ["b", "steps[1].x", "cel"],
    ]);
  });

  it("emits the source of a !cel-tagged sentinel with engine='cel'", () => {
    const value = { port: makeTaggedSentinel("cel", "variables.port") };
    expect(collect(value)).toEqual([["variables.port", "port", "cel"]]);
  });

  it("emits the source of a !literal-tagged sentinel with engine='literal'", () => {
    // The walker is generic over engines; downstream dispatch through the
    // registry decides whether the engine produces diagnostics. Today
    // literalEngine.analyze returns []; future engines may return real
    // findings without touching the walker.
    const value = { greeting: makeTaggedSentinel("literal", "Hello ${{ x }}") };
    expect(collect(value)).toEqual([["Hello ${{ x }}", "greeting", "literal"]]);
  });

  it("emits unknown-engine sentinels for forward-compat dispatch", () => {
    const value = { x: makeTaggedSentinel("future-engine", "expr") };
    expect(collect(value)).toEqual([["expr", "x", "future-engine"]]);
  });

  it("skips compiled values to avoid re-walking precompiled trees", () => {
    const compiled = { __compiled: true, source: "x", call: () => 1, nested: "${{ y }}" };
    expect(collect({ field: compiled })).toEqual([]);
  });

  it("does not descend into a live instance, whose graph is cyclic", () => {
    class Client {
      self: Client = this;
      label = makeTaggedSentinel("cel", "never.read");
    }
    const value = { client: new Client(), x: makeTaggedSentinel("cel", "a") };
    expect(collect(value)).toEqual([["a", "x", "cel"]]);
  });

  it("descends into a null-prototype object", () => {
    const bag = Object.assign(Object.create(null), { x: makeTaggedSentinel("cel", "a") });
    expect(collect({ bag })).toEqual([["a", "bag.x", "cel"]]);
  });

  it("spells a key the bare form cannot hold quoted, apart from a nested key", () => {
    const value = { "font.body": makeTaggedSentinel("cel", "a"), font: { body: makeTaggedSentinel("cel", "b") } };
    expect(collect(value)).toEqual([
      ["a", '["font.body"]', "cel"],
      ["b", "font.body", "cel"],
    ]);
  });

  it("returns no callbacks for plain primitives without ${{ }}", () => {
    expect(collect({ port: 8080, host: "localhost", flag: true })).toEqual([]);
  });

  it("does not double-emit when a tagged sentinel sits inside a deeply nested array", () => {
    const value = {
      routes: [
        { handler: { body: makeTaggedSentinel("cel", "request.query.name") } },
        { handler: { body: "literal" } },
      ],
    };
    expect(collect(value)).toEqual([
      ["request.query.name", "routes[0].handler.body", "cel"],
    ]);
  });
});
