/** What a chain is, and a root's members written into an expression as literals. */
import { describe, expect, it } from "vitest";
import {
  CelEnvironment,
  celUint,
  isCelMap,
  literalSpellingRefusal,
  parseExpression,
  plainMemberChain,
  rootMemberReads,
  serializeTree,
  substituteRootMembers,
} from "../src/index.js";

const parse = (source: string) => parseExpression(source).root;
const substituted = (source: string, members: Record<string, unknown>, declared?: string[]): string => {
  const result = substituteRootMembers(parse(source), "variables", members, declared);
  if (!result.ok) throw new Error(`${result.at}: ${result.reason}`);
  return serializeTree(result.tree);
};
const refused = (source: string, members: Record<string, unknown>) => substituteRootMembers(parse(source), "variables", members);

const MEMBERS = { title: "T", o: { a: 1n, b: "secret-host" }, xs: ["p", "q"], internal: "h" };
const environment = new CelEnvironment({ unlistedVariablesAreDyn: true, enableOptionalTypes: true });
const plain = (value: unknown): unknown => {
  if (isCelMap(value)) {
    return Object.fromEntries([...value.entries.values()].map((entry) => [String(entry.key), plain(entry.value)]));
  }
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object" && !(value instanceof Uint8Array)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
  }
  return value;
};
const outcome = (source: string, activation: Record<string, unknown>): unknown => {
  try {
    return { value: plain(environment.evaluate(source, activation)) };
  } catch (error) {
    return { error: (error as { code?: string }).code ?? String(error) };
  }
};

describe("plainMemberChain", () => {
  it("reads a root with plain member reads", () => {
    expect(plainMemberChain(parse("row.id"))).toEqual({ root: "row", path: ["id"] });
    expect(plainMemberChain(parse("row.`a-b`['c']"))).toEqual({ root: "row", path: ["a-b", "c"] });
    expect(plainMemberChain(parse("row"))).toEqual({ root: "row", path: [] });
  });

  it("refuses anything that computes", () => {
    for (const source of ["row.id.upperAscii()", "row.?id", "row[0]", "row[k]", ".row.id", "a + b", "row.id ?? 1"]) {
      expect(plainMemberChain(parse(source))).toBeUndefined();
    }
  });
});

describe("substituteRootMembers", () => {
  it("writes a member as its literal, keeping every other read", () => {
    expect(substituted("row.n < variables.max && size(row.tags) < variables.max", { max: 3n })).toBe(
      "row.n < 3 && size(row.tags) < 3",
    );
  });

  it("writes the spelling of each type", () => {
    expect(substituted("variables.v", { v: [1.5, "a", null, true, celUint(2n)] })).toBe("[1.5, \"a\", null, true, 2u]");
    expect(substituted("variables.v", { v: { k: 1n } })).toBe("{\"k\": 1}");
  });

  it("leaves a name the expression binds itself", () => {
    expect(substituted("xs.map(variables, variables.a) + [variables.a]", { a: 1n })).toBe("xs.map(variables, variables.a) + [1]");
    expect(substituted("xs.transformList(variables, v, variables.a) + [variables.a]", { a: 1n })).toBe(
      "xs.transformList(variables, v, variables.a) + [1]",
    );
  });

  it("writes only the value each literal path reaches", () => {
    expect(substituted('variables["title"]', MEMBERS)).toBe('"T"');
    expect(substituted("variables.o.a", MEMBERS)).toBe("1");
    expect(substituted("variables.o['a']", MEMBERS)).toBe("1");
    expect(substituted("variables.xs[1]", MEMBERS)).toBe('"q"');
    expect(substituted(".variables.o.a", MEMBERS)).toBe("1");
  });

  it("keeps the steps past the path, writing the container it reached and nothing beside it", () => {
    expect(substituted("variables.o[row.k]", MEMBERS)).toBe('{"a": 1, "b": "secret-host"}[row.k]');
    expect(substituted("variables.xs.map(x, x)", MEMBERS)).toBe('["p", "q"].map(x, x)');
    expect(substituted("variables.title.size()", MEMBERS)).toBe('"T".size()');
  });

  it("writes a container empty where it does not hold the step", () => {
    expect(substituted("variables.o.missing", MEMBERS)).toBe("{}.missing");
    expect(substituted("variables.xs[3]", MEMBERS)).toBe("[][3]");
    expect(substituted("variables.o.missing.deeper", MEMBERS)).toBe("{}.missing.deeper");
    expect(substituted("variables.x", {}, ["x"])).toBe("{}.x");
  });

  it("resolves an optional path to what it holds or to none", () => {
    expect(substituted("variables.?title", MEMBERS)).toBe('optional.of("T")');
    expect(substituted("variables.?o.a", MEMBERS)).toBe("optional.of(1)");
    expect(substituted("variables.?o.?z", MEMBERS)).toBe("optional.none()");
    expect(substituted("variables.?o.z.a", MEMBERS)).toBe("optional.none()");
    expect(substituted("variables.?x", {}, ["x"])).toBe("optional.none()");
    expect(substituted("variables.?title.x", MEMBERS)).toBe('optional.of("T").x');
  });

  it("answers a presence test without shipping the value", () => {
    expect(substituted("has(variables.o.a)", MEMBERS)).toBe("true");
    expect(substituted("has(variables.o.z)", MEMBERS)).toBe("false");
    expect(substituted("has(variables.title)", MEMBERS)).toBe("true");
    expect(substituted("has(variables.x) ? variables.x : 'd'", {}, ["x"])).toBe('false ? {}.x : "d"');
    expect(substituted("has(variables.o.z.a)", MEMBERS)).toBe("has({}.z.a)");
  });

  it("refuses a read of the root as a whole", () => {
    for (const source of ["variables", "variables[row.k]", "variables.map(k, k)", "'x' in variables", "variables == {}", "size(variables)"]) {
      expect(refused(source, MEMBERS), source).toMatchObject({ ok: false, at: "variables", whole: true });
    }
  });

  it("refuses a member the module does not declare, and one with no literal beside it only where read", () => {
    expect(refused("variables.nope", MEMBERS)).toMatchObject({ ok: false, at: "variables.nope" });
    expect(refused("variables.x", { x: Number.NaN })).toMatchObject({ ok: false, at: "variables.x" });
    expect(substituted("variables.o.name", { o: { name: "n", url: Symbol("url") } })).toBe('"n"');
    for (const source of ["variables.o", "variables.o.url", "variables.o.url.host"]) {
      expect(refused(source, { o: { name: "n", url: Symbol("url") } }), source).toMatchObject({ ok: false });
    }
    expect(literalSpellingRefusal({ a: [1n, Symbol("s")] })).toMatchObject({ at: "a[1]" });
  });

  it("leaves the tree unchanged when a read is refused", () => {
    const tree = parse("variables.title + variables");
    refused("variables.title + variables", MEMBERS);
    expect(serializeTree(tree)).toBe("variables.title + variables");
  });

  it("evaluates as the original does, errors included", () => {
    const paths = ["title", "o", "o.a", "o.b", "o.z", "xs", "xs[0]", "xs[1]", "xs[5]", "internal", "title.x", "o.a.b", "o.z.a"];
    const spellings = (path: string): string[] => {
      const [first, ...rest] = path.split(".");
      const dot = ["variables", first, ...rest].join(".");
      const optionalDot = ["variables", `?${first}`, ...rest].join(".");
      const quoted = `variables["${first}"]${rest.map((step) => `["${step}"]`).join("")}`.replace(/\["(\d+)"\]/g, "[$1]");
      return [dot, optionalDot, quoted, `has(${dot.replace(/\[(\d+)\]$/, "")})`, `${dot}.size()`, `variables.?${first}.?${rest.join(".?") || "z"}`];
    };
    const sources = paths.flatMap(spellings).concat(["variables.o[row.k]", "variables.xs[row.i]", "variables.o.map(k, k)", "[variables.title, variables.o.b]"]);
    let checked = 0;
    for (const source of sources) {
      if (parseExpression(source).diagnostics.length > 0) continue;
      const result = substituteRootMembers(parse(source), "variables", MEMBERS);
      if (!result.ok) continue;
      const rewritten = serializeTree(result.tree);
      for (const row of [{ k: "a", i: 1n }, { k: "q", i: 7n }]) {
        const original = outcome(source, { variables: MEMBERS, row });
        expect(outcome(rewritten, { row }), `${source} => ${rewritten}`).toEqual(original);
        checked++;
      }
      expect(rewritten, source).not.toContain("secret-host-extra");
    }
    expect(checked).toBeGreaterThan(60);
  });

  it("holds no sibling the read did not name", () => {
    for (const source of ['variables["title"]', "variables.o.a", "variables.xs[1]", "variables.?o.a", "has(variables.o.a)", "variables.o.missing"]) {
      const text = substituted(source, MEMBERS);
      expect(text, source).not.toMatch(/secret-host|"h"/);
    }
  });
});

describe("rootMemberReads", () => {
  it("lists each read's literal path and whether it is whole", () => {
    const reads = rootMemberReads(parse("variables.o.a + variables[row.k].x + size(variables) + variables.xs[1] + has(variables.o.z)"), "variables");
    expect(reads.map((read) => [read.steps.map((step) => step.key), read.whole, read.presence])).toEqual([
      [["o", "a"], false, false],
      [[], true, false],
      [[], true, false],
      [["xs", 1n], false, false],
      [["o", "z"], false, true],
    ]);
  });

  it("ends the path at the first computed step and keeps reading inside it", () => {
    const reads = rootMemberReads(parse("variables.o[row.k][variables.title]"), "variables");
    expect(reads.map((read) => read.steps.map((step) => step.key))).toEqual([["o"], ["title"]]);
  });

  it("skips a name the expression binds", () => {
    expect(rootMemberReads(parse("xs.map(variables, variables.a)"), "variables")).toEqual([]);
    expect(rootMemberReads(parse("xs.all(i, variables, variables.a)"), "variables")).toEqual([]);
  });
});
