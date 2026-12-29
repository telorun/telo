import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { readResourceRules, resolveRuleSubjects, findDynamicLeaf } from "../src/resource-rule.js";
import { RULE_COST_BUDGET } from "../src/rule-condition.js";
import {
  evaluateResourceRules,
  validateResourceRuleDeclarations,
} from "../src/validate-resource-rules.js";

/** Conditions are written with the `!cel` tag — the strict half reports one that
 *  is not, since untagged it stops being CEL to every surface but evaluation. */
const cel = (source: string) => makeTaggedSentinel("cel", source);

/** A table-shaped kind: a map of columns, a list of indexes, a list of foreign keys. */
const TABLE_SCHEMA = {
  type: "object",
  properties: {
    columns: { type: "object", additionalProperties: { type: "object" } },
    indexes: { type: "array", items: { type: "object" } },
    foreignKeys: { type: "array", items: { type: "object" } },
    ledger: { type: "string" },
  },
  "x-telo-resource-rules": [
    {
      in: "/indexes",
      condition: cel("this.columns.all(c, c in self.columns)"),
      code: "INDEX_UNKNOWN_COLUMN",
      message: "names a column this table does not declare",
    },
    {
      in: "/foreignKeys",
      condition: cel("size(this.columns) == size(this.references.columns)"),
      code: "FK_ARITY_MISMATCH",
      message: "lists a different number of columns on each side",
    },
    {
      in: "/columns",
      condition: cel('!(this.?renamedFrom.orValue("") in self.columns)'),
      code: "RENAME_SOURCE_STILL_DECLARED",
      message: "renames from a column this table still declares",
    },
  ],
};

const definition = (schema: unknown): ResourceManifest =>
  ({
    kind: "Telo.Definition",
    metadata: { name: "Table", module: "SQL" },
    extends: "Telo.Service",
    schema,
  }) as unknown as ResourceManifest;

const resource = (config: Record<string, unknown>): ResourceManifest =>
  ({ kind: "SQL.Table", metadata: { name: "orders" }, ...config }) as unknown as ResourceManifest;

const declarationMessages = (schema: unknown, moduleNames?: ReadonlySet<string>): string[] =>
  validateResourceRuleDeclarations(definition(schema), undefined, moduleNames).map(
    (i) => i.message,
  );

describe("resource rules — evaluation", () => {
  it("reports the offending element, not the resource", () => {
    const findings = evaluateResourceRules(
      resource({
        columns: { id: {}, customer_id: {} },
        indexes: [{ columns: ["customer_id"] }, { columns: ["custmer_id"] }],
      }),
      TABLE_SCHEMA,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: "violation",
      path: "indexes[1]",
      message: "names a column this table does not declare",
    });
  });

  it("calls plainSchema, which lowers a value type to the schema of its written text", () => {
    const plain =
      "{'title': 'Delay', 'type': 'string', 'pattern': r'^[-+]?(0|(([0-9]+(\\.[0-9]*)?|\\.[0-9]+)(ns|us|µs|μs|ms|s|m|h|d|w))+)$'}";
    const rules = (condition: string) => ({
      type: "object",
      "x-telo-resource-rules": [{ condition: cel(condition), code: "PLAIN", message: "is not plain" }],
    });
    const declared = resource({ field: { title: "Delay", "x-telo-type": { name: "Telo.Duration", minimum: "0s" } } });
    expect(evaluateResourceRules(declared, rules(`plainSchema(self.field) == ${plain}`))).toEqual([]);
    expect(evaluateResourceRules(declared, rules("plainSchema(self.field) == self.field"))).toMatchObject([
      { kind: "violation", message: "is not plain" },
    ]);
  });

  it("correlates an element against itself, not against every other element", () => {
    const findings = evaluateResourceRules(
      resource({
        columns: { a: {}, b: {} },
        foreignKeys: [
          { columns: ["a"], references: { columns: ["x"] } },
          { columns: ["a", "b"], references: { columns: ["x"] } },
        ],
      }),
      TABLE_SCHEMA,
    );
    expect(findings.map((f) => f.path)).toEqual(["foreignKeys[1]"]);
  });

  it("anchors a map entry by its key", () => {
    const findings = evaluateResourceRules(
      resource({ columns: { mail: {}, email: { renamedFrom: "mail" } } }),
      TABLE_SCHEMA,
    );
    expect(findings.map((f) => f.path)).toEqual(["columns.email"]);
  });

  it("passes a declaration with nothing wrong", () => {
    expect(
      evaluateResourceRules(
        resource({ columns: { id: {} }, indexes: [{ columns: ["id"] }] }),
        TABLE_SCHEMA,
      ),
    ).toEqual([]);
  });

  it("reports the skip when the collection itself is an expression", () => {
    const findings = evaluateResourceRules(
      resource({ columns: { id: {} }, indexes: { __tagged: true, engine: "cel", source: "variables.indexes" } }),
      TABLE_SCHEMA,
    );
    expect(findings).toMatchObject([
      { kind: "skipped", path: "indexes", dynamic: { path: "indexes", what: "a CEL expression" } },
    ]);
  });

  it("reports the skip when an element holds CEL, per element rather than per rule", () => {
    const findings = evaluateResourceRules(
      resource({
        columns: { id: {} },
        indexes: [
          { columns: [{ __compiled: true, source: "variables.col" }] },
          { columns: ["nope"] },
        ],
      }),
      TABLE_SCHEMA,
    );
    // The dynamic element is skipped AND reported; the literal one is still checked.
    expect(findings.map((f) => [f.kind, f.path])).toEqual([
      ["skipped", "indexes[0]"],
      ["violation", "indexes[1]"],
    ]);
  });

  it("skips only when a node the CONDITION READS is dynamic", () => {
    // A resource-wide rule takes the whole resource as its subject, so scanning
    // the subject would disable it on any manifest holding one unrelated
    // expression — `version: !cel "module.version"` is the conventional
    // spelling, so that would be most of them.
    const schema = {
      ...TABLE_SCHEMA,
      properties: { ...TABLE_SCHEMA.properties, version: { type: "string" } },
      "x-telo-resource-rules": [
        {
          condition: cel('self.ledger != ""'),
          code: "LEDGER_EMPTY",
          message: "ledger name is empty",
        },
      ],
    };
    const withUnrelatedCel = resource({
      ledger: "",
      version: { __compiled: true, source: "module.version" },
    });
    expect(evaluateResourceRules(withUnrelatedCel, schema)).toMatchObject([
      { kind: "violation" },
    ]);

    const withReadCel = resource({
      ledger: { __compiled: true, source: "variables.ledger" },
    });
    expect(evaluateResourceRules(withReadCel, schema)).toMatchObject([{ kind: "skipped" }]);
  });

  it("skips a member read through an expression, never reading the expression's own fields", () => {
    // A tagged expression carries an `engine` field of its own: a rule reading
    // `self.storage.engine` past it must not compare that.
    const schema = {
      type: "object",
      properties: { storage: { type: "object", properties: { engine: { type: "string" } } } },
      "x-telo-resource-rules": [
        { condition: cel("self.storage.engine == 'memory'"), code: "ENGINE_NOT_MEMORY", message: "stores off memory" },
      ],
    };
    const findings = evaluateResourceRules(resource({ storage: cel("self.storage") }), schema);
    expect(findings).toMatchObject([{ kind: "skipped", dynamic: { path: "self.storage", what: "a CEL expression" } }]);
  });

  describe("a member read through a comprehension's variable", () => {
    const schema = {
      type: "object",
      properties: { routes: { type: "array", items: { type: "object" } } },
      "x-telo-resource-rules": [
        {
          condition: cel('self.routes.all(r, r.path.startsWith("/"))'),
          code: "ROUTE_PATH_RELATIVE",
          message: "a route's path does not start with '/'",
        },
      ],
    };
    const expression = { __compiled: true, source: "request.query.q" };

    it("runs when an unrelated field of an element holds an expression", () => {
      const findings = evaluateResourceRules(
        resource({
          routes: [
            { path: "/ok", handler: expression },
            { path: "relative", inputs: { q: expression } },
          ],
        }),
        schema,
      );
      expect(findings.map((f) => f.kind)).toEqual(["violation"]);
    });

    it("is skipped, naming the member, when that member holds an expression", () => {
      const findings = evaluateResourceRules(
        resource({ routes: [{ path: "/ok" }, { path: expression }] }),
        schema,
      );
      expect(findings).toMatchObject([
        { kind: "skipped", dynamic: { path: "self.routes[1].path", what: "a CEL expression" } },
      ]);
    });

    it("still reads every element whole where the variable is used bare", () => {
      const bare = {
        ...schema,
        "x-telo-resource-rules": [
          {
            condition: cel("self.routes.all(r, size(r) > 0)"),
            code: "ROUTE_EMPTY",
            message: "a route declares nothing",
          },
        ],
      };
      const findings = evaluateResourceRules(
        resource({ routes: [{ path: "/ok", handler: expression }] }),
        bare,
      );
      expect(findings).toMatchObject([
        { kind: "skipped", dynamic: { path: "self.routes[0].handler" } },
      ]);
    });
  });

  it("reports a throwing rule as a defect in the rule, at no element's expense", () => {
    const findings = evaluateResourceRules(resource({ columns: { id: {} } }), {
      ...TABLE_SCHEMA,
      "x-telo-resource-rules": [
        {
          in: "/columns",
          condition: cel("self.nope.missing"),
          code: "BROKEN",
          message: "unreachable",
        },
      ],
    });
    expect(findings[0]).toMatchObject({ kind: "failed" });
    expect((findings[0] as { reason: string }).reason).toMatch(/no such key/);
  });

  it("evaluates the whole-resource form when `in:` is omitted", () => {
    const schema = {
      ...TABLE_SCHEMA,
      "x-telo-resource-rules": [
        {
          condition: cel('self.ledger != ""'),
          code: "LEDGER_EMPTY",
          message: "ledger name is empty",
          severity: "warning",
        },
      ],
    };
    expect(evaluateResourceRules(resource({ ledger: "" }), schema)).toMatchObject([
      { kind: "violation", path: "" },
    ]);
    expect(evaluateResourceRules(resource({ ledger: "telo_schema" }), schema)).toEqual([]);
  });

  it("says nothing about a collection the resource omits", () => {
    expect(evaluateResourceRules(resource({ columns: { id: {} } }), TABLE_SCHEMA)).toEqual([]);
  });

  it("stops a rule where its subject loop's one cost budget runs out, whatever the machine", () => {
    // Each subject costs `self` and `.indexes` (2) plus one unit per element, so the loop's
    // shared budget runs out inside a subject this arithmetic names.
    const count = Math.ceil(Math.sqrt(RULE_COST_BUDGET)) + 1;
    const perSubject = count + 2;
    const findings = evaluateResourceRules(
      resource({ indexes: Array.from({ length: count }, () => ({ columns: [] })) }),
      {
        ...TABLE_SCHEMA,
        "x-telo-resource-rules": [
          { in: "/indexes", condition: cel("self.indexes.all(i, true)"), code: "QUADRATIC", message: "never" },
        ],
      },
    );
    expect(findings).toMatchObject([
      { kind: "over-budget", path: `indexes[${Math.floor(RULE_COST_BUDGET / perSubject)}]` },
    ]);
  });
});

describe("resource rules — `ancestors`", () => {
  const rules = (condition: string, message: unknown = "stands too deep") => ({
    type: "object",
    properties: { label: { type: "string" }, parts: { type: "array", items: { type: "object" } } },
    "x-telo-resource-rules": [{ in: "/parts(/*/parts)*", condition: cel(condition), code: "PART_REFUSED", message }],
  });
  const tree = resource({ label: "root", parts: [{ label: "a", parts: [{ label: "b", parts: [{ label: "c" }] }] }] });

  it("holds every object around the element, the resource first and the nearest last, no list among them", () => {
    const message = makeTaggedSentinel("interpolate", "${{ this.label }} stands under ${{ ancestors.map(a, a.label).join(' / ') }}.");
    const findings = evaluateResourceRules(tree, rules("ancestors[0] == self && size(ancestors) < 3", message));
    expect(findings).toMatchObject([
      { kind: "violation", path: "parts[0].parts[0].parts[0]", message: "c stands under root / a / b." },
    ]);
  });

  it("judges the count of them and a member of one, whatever expression another member holds", () => {
    const written = resource({ note: cel("variables.note"), parts: [{ label: "a", parts: [{ label: "b", parts: [{ label: "c" }] }] }] });
    const nearest = "size(ancestors) < 3 || ancestors[size(ancestors) - 1].label != 'b'";
    expect(evaluateResourceRules(written, rules(nearest))).toMatchObject([{ kind: "violation", path: "parts[0].parts[0].parts[0]" }]);
  });

  it("skips the rule where an ancestor's member it reads is an expression, naming the member", () => {
    const written = resource({ label: "root", parts: [{ label: cel("variables.label"), parts: [{ label: "b" }] }] });
    expect(evaluateResourceRules(written, rules("ancestors.all(a, a.label != 'b')"))).toMatchObject([
      { kind: "skipped", path: "parts[0].parts[0]", dynamic: { path: "ancestors[1].label", what: "a CEL expression" } },
    ]);
  });

  it("is an unknown name at the kind in a rule with no `in:`", () => {
    const { in: _, ...rule } = rules("size(ancestors) < 3")["x-telo-resource-rules"][0]!;
    expect(declarationMessages({ type: "object", "x-telo-resource-rules": [rule] })).toEqual([
      expect.stringContaining("ancestors"),
    ]);
  });
});

describe("resource rules — declaration validation", () => {
  it("accepts the table rules", () => {
    expect(declarationMessages(TABLE_SCHEMA)).toEqual([]);
  });

  it("rejects an `in:` the kind does not declare — the anchor must exist", () => {
    const found = declarationMessages({
      ...TABLE_SCHEMA,
      "x-telo-resource-rules": [
        { in: "/indices", condition: cel("true"), code: "C", message: "m" },
      ],
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/does not declare/);
  });

  it("rejects an `in:` naming a scalar", () => {
    expect(
      declarationMessages({
        ...TABLE_SCHEMA,
        "x-telo-resource-rules": [{ in: "/ledger", condition: cel("true"), code: "C", message: "m" }],
      })[0],
    ).toMatch(/not a collection/);
  });

  describe("a pointer repeating a group", () => {
    /** A navigation tree declared by a named shape whose groups hold more of it. */
    const ITEM = {
      oneOf: [
        { type: "object", properties: { type: { const: "page" }, page: {} } },
        { type: "object", properties: { type: { const: "group" }, items: { type: "array", items: { $ref: "telo:Nav/Item" } } } },
      ],
    };
    const NAV_SCHEMA = (pointer: string) => ({
      type: "object",
      properties: { navigation: { $ref: "telo://Nav/Navigation" } },
      "x-telo-resource-rules": [{ in: pointer, condition: cel("true"), code: "C", message: "m" }],
    });
    const shapes = (ref: string) =>
      ({
        "telo://Nav/Navigation": { schema: { type: "object", properties: { items: { type: "array", items: { $ref: "telo:Nav/Item" } } } }, module: "Nav" },
        "telo:Nav/Item": { schema: ITEM, module: "Nav" },
      })[ref];
    const messages = (pointer: string) =>
      validateResourceRuleDeclarations(definition(NAV_SCHEMA(pointer)), undefined, undefined, undefined, shapes).map((i) => i.message);

    it("is accepted where every repetition reaches a collection, through named shapes and union branches", () => {
      expect(messages("/navigation/items(/*/items)*")).toEqual([]);
    });

    it("is refused where the group names nothing", () => {
      expect(messages("/navigation/items(/*/children)*")[0]).toMatch(/repeats a group that names nothing/);
    });

    it("is refused where it is not well formed", () => {
      expect(messages("/navigation/items(/*/items)")[0]).toMatch(/repeated groups/);
    });
  });

  it("rejects a function only the running host supplies, naming its library", () => {
    expect(
      declarationMessages({
        ...TABLE_SCHEMA,
        "x-telo-resource-rules": [
          { condition: cel('sha256(self.ledger) != ""'), code: "C", message: "m" },
        ],
      })[0],
    ).toBe("Rule condition: 'sha256()' belongs to the 'hashing' library, which only the running host supplies, so the rule cannot run at telo check.");
  });

  it("rejects a non-deterministic function — a verdict that depends on when it ran", () => {
    expect(
      declarationMessages({
        ...TABLE_SCHEMA,
        "x-telo-resource-rules": [
          { condition: cel('nowIso("UTC") != ""'), code: "C", message: "m" },
        ],
      })[0],
    ).toMatch(/re-evaluates per call/);
  });

  it("rejects a duplicate rule code — data.rule would not tell them apart", () => {
    expect(
      declarationMessages({
        ...TABLE_SCHEMA,
        "x-telo-resource-rules": [
          { condition: cel("true"), code: "C", message: "m" },
          { condition: cel("true"), code: "C", message: "m" },
        ],
      })[0],
    ).toMatch(/already used by rule 0/);
  });

  it("requires condition, code and message", () => {
    expect(declarationMessages({ "x-telo-resource-rules": [{}] })).toHaveLength(3);
  });

  it("rejects a non-array annotation", () => {
    expect(declarationMessages({ "x-telo-resource-rules": { in: "/x" } })[0]).toMatch(
      /must be an array/,
    );
  });

  it("reads a precompiled !cel condition through its source", () => {
    const rules = readResourceRules({
      "x-telo-resource-rules": [
        {
          condition: { __compiled: true, source: "self.a == 1" },
          code: "C",
          message: "m",
        },
      ],
    });
    expect(rules[0]?.condition).toBe("self.a == 1");
  });
});

describe("resource rules — subject resolution", () => {
  it("yields one subject per array item and per map entry", () => {
    expect(resolveRuleSubjects({ a: [1, 2] }, "/a")).toEqual([
      { path: "a[0]", value: 1 },
      { path: "a[1]", value: 2 },
    ]);
    expect(resolveRuleSubjects({ a: { k: 1 } }, "/a")).toEqual([
      { path: "a.k", value: 1, key: "k" },
    ]);
  });

  it("yields every element of every collection a repeated group reaches, at any depth", () => {
    const tree = {
      items: [
        { type: "page", name: "a" },
        { type: "group", items: [{ type: "group", items: [{ type: "page", name: "b" }] }] },
      ],
    };
    expect(resolveRuleSubjects(tree, "/items(/*/items)*")?.map((subject) => subject.path)).toEqual([
      "items[0]",
      "items[1]",
      "items[1].items[0]",
      "items[1].items[0].items[0]",
    ]);
  });

  it("yields a place two alternatives of a group both reach once", () => {
    const tree = { items: [{ items: [{ name: "a" }] }] };
    expect(resolveRuleSubjects(tree, "/items(/*/items|/0/items)*")?.map((subject) => subject.path)).toEqual([
      "items[0]",
      "items[0].items[0]",
    ]);
  });

  it("does not look inside an expression, at the pointer or on the way to it, and says where it stopped", () => {
    const cel = { __tagged: true, engine: "cel", source: "variables.items" };
    expect(resolveRuleSubjects({ items: cel }, "/items")).toEqual([
      { path: "items", value: cel, dynamic: { path: "items", what: "a CEL expression" } },
    ]);
    expect(resolveRuleSubjects({ items: [{ items: cel }] }, "/items(/*/items)*")).toEqual([
      { path: "items[0]", value: { items: cel } },
      { path: "items[0].items", value: cel, dynamic: { path: "items[0].items", what: "a CEL expression" } },
    ]);
  });

  it("reads a place of a pattern holding no collection as one holding nothing", () => {
    expect(resolveRuleSubjects({ items: [{ items: "scalar" }, { items: [1] }] }, "/items(/*/items)*")?.map((s) => s.path)).toEqual([
      "items[0]",
      "items[1]",
      "items[1].items[0]",
    ]);
  });

  it("distinguishes an absent collection from a scalar at the pointer", () => {
    expect(resolveRuleSubjects({}, "/a")).toEqual([]);
    expect(resolveRuleSubjects({ a: "scalar" }, "/a")).toBeUndefined();
  });

  it("finds a CEL leaf at any depth but stops at a nested kind", () => {
    expect(findDynamicLeaf({ a: { b: [{ __compiled: true }] } })).toEqual({
      path: "a.b[0]",
      what: "a CEL expression",
    });
    expect(findDynamicLeaf({ a: { kind: "X", b: { __compiled: true } } })).toBeUndefined();
  });

  // A `!ref` is a tagged sentinel like a `!cel`, and reading it as one switched
  // off every rule that touched a slot holding a reference — reporting a CEL
  // expression in a manifest containing none.
  it("reads a !ref sentinel as a value, not as an expression", () => {
    const ref = { __tagged: true, engine: "ref", source: "messageRole" };
    expect(findDynamicLeaf({ columns: { role: { type: ref } } })).toBeUndefined();
  });

  // The other deferred tags DO block a rule — their value is read at creation —
  // but the diagnostic has to name the tag rather than claim CEL.
  it("names the tag for a deferred embed", () => {
    const embed = { __tagged: true, engine: "include-bytes", source: "./logo.png" };
    expect(findDynamicLeaf({ icon: embed })).toEqual({
      path: "icon",
      what: "an !include-bytes embed",
    });
  });
});
