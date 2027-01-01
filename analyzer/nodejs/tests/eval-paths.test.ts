import { describe, expect, it, vi } from "vitest";
import {
  buildEvalPaths,
  celEvalSites,
  concreteEvalPaths,
  declaredBranchSegments,
  evalModeBranchConflicts,
  evalPathCovers,
  evalPathsCover,
  scopeMatchOf,
} from "../src/eval-paths.js";

describe("evalPathCovers — shared x-telo-eval containment rule", () => {
  it("`**` covers everything", () => {
    expect(evalPathCovers("**", "anything.at.all[3]")).toBe(true);
    expect(evalPathCovers("**", "")).toBe(true);
  });

  it("a dotted path covers itself and any descendant", () => {
    expect(evalPathCovers("handler", "handler")).toBe(true);
    expect(evalPathCovers("handler", "handler.body")).toBe(true);
    expect(evalPathCovers("handler", "handler[0]")).toBe(true);
    expect(evalPathCovers("a.b", "a.b.c.d")).toBe(true);
  });

  it("does not cover a sibling, a prefix that is not a boundary, or an ancestor", () => {
    expect(evalPathCovers("a.b", "a.bc")).toBe(false); // not a path boundary
    expect(evalPathCovers("handler", "handlers")).toBe(false);
    expect(evalPathCovers("a.b", "a")).toBe(false); // ancestor is not covered
    expect(evalPathCovers("a", "b")).toBe(false);
  });

  it("evalPathsCover is the any-of lift over the set", () => {
    expect(evalPathsCover(["x", "y"], "y.z")).toBe(true);
    expect(evalPathsCover(["**"], "whatever")).toBe(true);
    expect(evalPathsCover(["a", "b"], "c")).toBe(false);
  });
});

describe("eval paths below maps, lists and a recursive $ref", () => {
  const field = {
    type: "object",
    properties: {
      selector: { type: "string", "x-telo-eval": "compile" },
      type: { type: "string" },
      fields: { type: "object", additionalProperties: { $ref: "#/$defs/Field" } },
    },
  };
  const schema = {
    type: "object",
    $defs: { Field: field },
    properties: {
      fields: { type: "object", additionalProperties: { $ref: "#/$defs/Field" } },
      rows: { type: "array", items: { type: "object", properties: { when: { "x-telo-eval": "runtime" } } } },
    },
  };

  it("names every depth of a recursive shape with one repeated group", () => {
    expect(buildEvalPaths(schema)).toEqual({
      compile: ["fields.*(.fields.*)*.selector"],
      runtime: ["rows[*].when"],
    });
  });

  it("covers the concrete paths at every depth, and nothing beside them", () => {
    const [selectors] = buildEvalPaths(schema).compile;
    expect(
      ["fields.a.selector", "fields.b.fields.c.selector", "fields.b.fields.c.fields.d.selector", "fields.a.type", "fields.a"].map(
        (target) => evalPathCovers(selectors!, target),
      ),
    ).toEqual([true, true, true, false, false]);
    expect(evalPathCovers("rows[*].when", "rows[2].when")).toBe(true);
  });

  it("finds each concrete place a pattern names in a value", () => {
    const value = {
      fields: { a: { selector: "h1", type: "text" }, b: { selector: ".x", fields: { c: { selector: "p" } } } },
    };
    expect(concreteEvalPaths(value, "fields.*(.fields.*)*.selector")).toEqual([
      ["fields", "a", "selector"],
      ["fields", "b", "selector"],
      ["fields", "b", "fields", "c", "selector"],
    ]);
    expect(concreteEvalPaths(value, "fields.a")).toEqual([["fields", "a"]]);
  });

  it("spells a property name the bare form cannot hold quoted, covering only its own key", () => {
    const quoted = {
      type: "object",
      properties: {
        "*": { "x-telo-eval": "runtime" },
        "font.body": { "x-telo-eval": "compile" },
        tokens: { type: "object", additionalProperties: { type: "object", properties: { when: { "x-telo-eval": "runtime" } } } },
      },
    };
    const paths = buildEvalPaths(quoted);
    expect(paths).toEqual({ compile: ['["font.body"]'], runtime: ['["*"]', "tokens.*.when"] });
    expect(["other", '["*"]', "font.body"].map((target) => evalPathCovers('["*"]', target))).toEqual([false, true, false]);
    expect(["font.body", '["font.body"]'].map((target) => evalPathCovers('["font.body"]', target))).toEqual([false, true]);
    expect(evalPathCovers("tokens.*.when", 'tokens["a.b"].when')).toBe(true);
    expect(concreteEvalPaths({ "font.body": 1, font: { body: 2 } }, '["font.body"]')).toEqual([["font.body"]]);
  });

  it("walks only plain containers, and only under the pattern's literal prefix", () => {
    class Instance {
      selector = "not configuration";
    }
    const value = {
      fields: { a: new Instance(), b: { selector: "p" }, bytes: new Uint8Array([1, 2, 3]) },
      other: {
        get selector(): string {
          throw new Error("walked outside the pattern's prefix");
        },
      },
    };
    expect(concreteEvalPaths(value, "fields.*.selector")).toEqual([["fields", "b", "selector"]]);
  });
});

describe("x-telo-eval beside a local $ref", () => {
  it("is read before the reference is followed", () => {
    expect(
      buildEvalPaths({
        type: "object",
        $defs: { B: { type: "object", properties: { x: { "x-telo-eval": "compile" } } } },
        properties: { body: { $ref: "#/$defs/B", "x-telo-eval": "runtime" } },
      }),
    ).toEqual({ compile: [], runtime: ["body"] });
  });
});

describe("a mark beneath a compile container", () => {
  it("is a site of its own, while nothing beneath a runtime field is", () => {
    expect(
      buildEvalPaths({
        type: "object",
        properties: {
          settings: {
            type: "object",
            "x-telo-eval": "compile",
            properties: { label: { type: "string" }, text: { type: "string", "x-telo-eval": "runtime" } },
          },
          handler: {
            type: "object",
            "x-telo-eval": "runtime",
            properties: { timeout: { type: "string", "x-telo-eval": "compile" } },
          },
        },
      }),
    ).toEqual({ compile: ["settings"], runtime: ["settings.text", "handler"] });
  });
});

describe("scopeMatchOf — where a scope meets a concrete place", () => {
  const tail = "(.children[*]|.tabs[*].children[*])*.when";

  it("answers the place it matched and the end of its last index, whatever literal text precedes the pattern", () => {
    const inside = "resources[21].content.children[0].tabs[3].children[12]";
    expect(scopeMatchOf(`${inside}.when.left`, `$.resources[21].content${tail}`)).toEqual({
      prefix: `${inside}.when`,
      itemEnd: inside.length,
    });
    expect(scopeMatchOf("resources[21].content.when", `$.resources[21].content${tail}`)).toEqual({
      prefix: "resources[21].content.when",
      itemEnd: 0,
    });
    expect(scopeMatchOf('["a.b"].rows[2].x', '$["a.b"].rows[*]')).toEqual({ prefix: '["a.b"].rows[2]', itemEnd: 15 });
    expect(scopeMatchOf("[4].x", "$[*]")).toEqual({ prefix: "[4]", itemEnd: 3 });
    expect(scopeMatchOf("tokens.a.when", "$.tokens.*")).toEqual({ prefix: "tokens.a", itemEnd: 0 });
  });

  it("does not match another literal place, or one that only starts alike", () => {
    expect(scopeMatchOf("resources[2].content.when", `$.resources[21].content${tail}`)).toBeUndefined();
    expect(scopeMatchOf("resources[21].contents.when", `$.resources[21].content${tail}`)).toBeUndefined();
    expect(scopeMatchOf("rows[2]x", "$.rows[*]")).toBeUndefined();
  });

  it("compiles one expression for the scopes that differ only in their literal text", () => {
    const compiled = vi.spyOn(globalThis, "RegExp");
    try {
      const shared = "(.panes[*])*.shown";
      for (let i = 0; i < 50; i++) {
        expect(scopeMatchOf(`parts[${i}].panes[1].shown`, `$.parts[${i}]${shared}`)?.itemEnd).toBe(`parts[${i}].panes[1]`.length);
      }
      expect(compiled).toHaveBeenCalledTimes(1);
    } finally {
      compiled.mockRestore();
    }
  });
});

describe("a long chain of named shapes", () => {
  type Schema = Record<string, any>;
  const END: Schema = { properties: { when: { "x-telo-eval": "runtime" } } };

  /** How a shape leads to the next, and the path `links` of them add. */
  const FORMS: Record<string, { link(next: Schema): Schema; path(links: number): string }> = {
    $ref: { link: (next) => next, path: () => "" },
    allOf: { link: (next) => ({ allOf: [next] }), path: () => "" },
    property: { link: (next) => ({ properties: { next } }), path: (links) => "next.".repeat(links) },
    oneOf: { link: (next) => ({ oneOf: [next, { type: "null" }] }), path: () => "" },
  };

  /** A kind whose property `v` holds the first of `links` shapes, each leading to the next, the last
   *  being `END`; `followed` is told of each read of a `$ref`, `asked` of each lookup. */
  function chain(links: number, form: keyof typeof FORMS, { followed, asked }: { followed?: () => void; asked?: () => void } = {}) {
    const to = (next: number): Schema =>
      Object.defineProperty({}, "$ref", { enumerable: true, get: () => (followed?.(), `telo:Acme/S${next}`) });
    const shapes = new Map<string, Schema>([[`telo:Acme/S${links}`, END]]);
    for (let i = 1; i < links; i++) shapes.set(`telo:Acme/S${i}`, FORMS[form]!.link(to(i + 1)));
    return { schema: { properties: { v: to(1) } } as Schema, lookup: (id: string) => (asked?.(), shapes.get(id)) };
  }

  it.each(Object.keys(FORMS))("is read to its end, each written as %s", (form) => {
    const links = 10_000;
    const { schema, lookup } = chain(links, form);
    const sites = celEvalSites(schema, lookup);
    expect(sites.runtime).toEqual([`v.${FORMS[form]!.path(links - 1)}when`]);
    expect(evalModeBranchConflicts(schema, lookup)).toEqual([]);
    expect([...declaredBranchSegments(schema.properties.v, schema, lookup, () => false)]).toEqual([form === "property" ? ".next" : ".when"]);
  });

  /** What `count` answers of each size grows with it. */
  function growsWithLinks(count: (links: number) => number) {
    let before: number | undefined;
    for (const links of [250, 500, 1_000]) {
      const found = count(links);
      if (before !== undefined) expect(found).toBeLessThanOrEqual(2.5 * before);
      before = found;
    }
  }

  it("judges each union's branches a bounded number of times", () => {
    growsWithLinks((links) => {
      let followed = 0;
      const { schema, lookup } = chain(links, "oneOf", { followed: () => followed++ });
      evalModeBranchConflicts(schema, lookup);
      return followed;
    });
  });

  it("asks for each shape a bounded number of times, however many of them the kind names", () => {
    growsWithLinks((links) => {
      let asked = 0;
      const { schema, lookup } = chain(links, "property", { asked: () => asked++ });
      for (let i = 2; i <= links; i++) schema.properties[`v${i}`] = { $ref: `telo:Acme/S${i}` };
      expect(celEvalSites(schema, lookup).runtime).toHaveLength(links);
      return asked;
    });
  });
});
