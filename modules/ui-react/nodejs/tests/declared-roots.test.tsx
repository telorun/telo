// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { failuresLogged } from "../src/browser/failure-log.js";
import { expressionOf } from "./delegated-support.js";
import { loadFixtureComponents, render, type Rendered } from "./harness.js";
import { address, buttonOf, call, component, formNode, listColumn, listingNode, memoryState, promptOf, queryNode, todos } from "./spec-nodes.js";

// Imported before any test renders: an import begun inside a render can outlast the turns `render` waits for.
const fixtureLayouts = (await import("../../tests/__fixtures__/components/nodejs/src/layouts.js")) as Record<string, unknown>;

let rendered: Rendered | undefined;
vi.spyOn(console, "error").mockImplementation(() => undefined);
afterEach(async () => {
  await failuresLogged();
  rendered?.unmount();
  rendered = undefined;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sum = (root: string, property: string) => expressionOf(`${root}.${property} + 1`);
const value = (binding: unknown) => ({ type: "value", value: binding, present: { type: "integer" } });
const listing = (layout: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  listingNode({ rowStyle: undefined, create: null, edit: null, delete: false, layout, ...more });
const show = (children: unknown[], more: Record<string, unknown> = {}) =>
  render({ path: "/", loadModule: loadFixtureComponents, collections: { "/api/todos": todos }, pages: { "/": { title: "Declared", children: children as never } }, ...more } as never);
const drawn = (r: Rendered, part: string) => r.parts(part).map((each) => each.textContent);

describe("`row` over a record, in the declared representation", () => {
  const content = value(sum("row", "id"));
  const statuses = { property: "status", values: "all", enum: ["open", "blocked", "done"], labels: [] };
  const move = call("/api/moves", null, { type: "object", properties: { id: { type: "integer" } } }, { inputs: {} });
  const layouts: [string, Record<string, unknown>, string][] = [
    ["a table", { type: "table", columns: [{ header: "N", value: sum("row", "id"), labels: [] }], reads: {} }, "table-cell"],
    ["a list", { type: "list", content, reads: {} }, "value"],
    ["cards", { type: "cards", content, size: "md", reads: {} }, "value"],
    ["a board", { type: "board", content, move, reads: { groups: statuses } }, "value"],
  ];

  it.each(layouts)("is an int in %s: `row.id + 1` draws the sum", async (_name, layout, part) => {
    rendered = await show([listing(layout)]);
    expect(drawn(rendered, part).filter((text) => text !== "")).toEqual(expect.arrayContaining(["2", "3"]));
  });

  it("is an int in a component layout's props, and in a component drawn in a table cell", async () => {
    const strip = { type: "component", module: { digest: "c".repeat(64), name: "layouts.js" }, export: "RecordStrip", abi: "ui_react_layouts-3", external: ["react"], stylesheets: [], props: { text: expressionOf("string(row.id + 1)") }, reads: {} };
    rendered = await show([listing(strip)], { loadModule: async () => fixtureLayouts });
    expect([...document.querySelectorAll('[data-fixture="chip"]')].map((chip) => chip.textContent)).toEqual(["2", "3"]);
    rendered.unmount();
    const pill = component("Pill", { n: sum("row", "id") });
    const Pill = (props: Record<string, unknown>) => <b data-telo-part="pill">{String(props.n)}</b>;
    rendered = await show([listing({ type: "table", columns: [{ type: "component", header: "N", cell: pill, labels: [] }], reads: {} })], { loadModule: async () => ({ Pill }) });
    expect(drawn(rendered, "pill")).toEqual(["2", "3"]);
  });

  it("is an int in a `list` node over the schema of its rows, and in a markdown annotation over its own", async () => {
    const row = { type: "object", properties: { id: { type: "integer" } } };
    rendered = await show([{ type: "list", rows: { value: [{ id: 1 }] }, row, columns: [listColumn("N", { value: sum("row", "id"), labels: [] })], rowActionsDisplay: "auto" }]);
    expect(drawn(rendered, "table-cell")).toEqual(["2"]);
    rendered.unmount();
    const action = call("/api/mark", "Mark", { type: "object", properties: {} }, { inputs: {} });
    const markdown = { type: "markdown", value: { value: "one" }, fill: false, annotations: { rows: { value: [{ id: 1, line: 1 }] }, line: expressionOf("row.line"), count: sum("row", "id"), row: { type: "object", properties: { id: { type: "integer" }, line: { type: "integer" } } }, action } };
    rendered = await show([listing({ type: "list", content: markdown, reads: {} }, { schema: { type: "object", properties: { id: { type: "string" } } } })]);
    expect(drawn(rendered, "badge")[0]).toBe("2");
  });
});

describe("a failing column of a listing's table", () => {
  it("draws `value-error` in the cell, a plain one and a relation's alike, and the other cells still draw", async () => {
    const columns = [
      { header: "Id", value: expressionOf("row.id"), labels: [] },
      { header: "Broken", value: expressionOf("row.id / 0"), labels: [] },
      { header: "Author", value: expressionOf("row.id / 0"), relation: "authorId", labels: [] },
    ];
    rendered = await show([listing({ type: "table", columns, reads: {} })]);
    expect([rendered.parts("value-error").length, drawn(rendered, "table-cell").filter((text) => text === "1")]).toEqual([4, ["1"]]);
  });
});

describe("`result`, `input` and `error` of a call, in the declared representation", () => {
  const schema = { type: "object", properties: { copies: { type: "integer" } } };
  const answer = { type: "object", properties: { count: { type: "integer" } } };
  const node = buttonOf(
    call("/api/count", "Go", schema, {
      inputs: { copies: { value: 2 } },
      answer,
      result: { type: "stack", children: [value(sum("result", "count")), value(sum("input", "copies"))] },
      failure: { type: "stack", children: [value(sum("error", "status"))] },
    }),
  );

  it("are ints: the result and the input of a success, the status of a failure", async () => {
    rendered = await show([node], { answers: { "/api/count": () => json({ count: 4 }) } });
    await rendered.click(rendered.part("button"));
    expect(drawn(rendered, "value")).toEqual(["5", "3"]);
    rendered.unmount();
    rendered = await show([node], { answers: { "/api/count": () => json({}, 503) } });
    await rendered.click(rendered.part("button"));
    expect(drawn(rendered, "value")).toEqual(["504"]);
  });
});

describe("an unsigned integer node, in the declared representation", () => {
  const unsigned = { type: "integer", format: "uint64", "x-telo-type": "Telo.Uint64" };
  const plus = (root: string, property: string) => value(expressionOf(`${root}.${property} + 1u`));

  it("is a uint: `row.u + 1u` over a listing row and `result.u + 1u` over an answer draw the sum", async () => {
    const column = { header: "N", value: expressionOf("row.id + 1u"), labels: [] };
    rendered = await show([listing({ type: "table", columns: [column], reads: {} }, { schema: { type: "object", properties: { id: unsigned } } })]);
    expect(drawn(rendered, "table-cell").filter((text) => text !== "")).toEqual(expect.arrayContaining(["2", "3"]));
    expect(rendered.parts("value-error")).toHaveLength(0);
    rendered.unmount();
    const node = buttonOf(
      call("/api/count", "Go", { type: "object", properties: {} }, {
        inputs: {},
        answer: { type: "object", properties: { u: unsigned } },
        result: { type: "stack", children: [plus("result", "u")] },
      }),
    );
    rendered = await show([node], { answers: { "/api/count": () => json({ u: 4 }) } });
    await rendered.click(rendered.part("button"));
    expect(drawn(rendered, "value")).toEqual(["5"]);
  });
});

describe("`prompt` and `form`, in the declared representation", () => {
  it("are ints: a prompt's integer field sums, and so does a form's the query following it reads", async () => {
    const schema = { type: "object", required: ["count"], properties: { count: { type: "integer", title: "Count" } } };
    const prompted = buttonOf(call("/api/prompted", "Ask", schema, { inputs: { count: sum("prompt", "count") }, prompt: promptOf(schema, ["count"]) }));
    rendered = await show([prompted], { answers: { "/api/prompted": () => new Response(null, { status: 204 }) } });
    await rendered.click(rendered.part("button"));
    const dialog = document.querySelector<HTMLElement>('[data-surface="confirmation"]')!;
    await rendered.enter(dialog.querySelector('[data-telo-part="input"]')!, "4");
    await rendered.click(dialog.querySelector('[data-telo-part="submit"]')!);
    expect(rendered.sent.map((each) => each.body)).toEqual([{ count: 5 }]);
    rendered.unmount();

    const limit = { type: "object", required: ["limit"], properties: { limit: { type: "integer", title: "Limit", minimum: 1 } } };
    const form = formNode("/unused", { id: "Test/limit", schema: limit, record: null, fields: [{ type: "input", property: "limit", label: "Limit", control: "auto" }], state: memoryState(["limit"]) });
    const read = queryNode({}, { id: "Test/read", method: "QUERY", url: address("/api/read"), form: "Test/limit", input: { body: { map: { next: sum("form", "limit") } } } });
    rendered = await show([form, read], { answers: { "/api/read": () => json({ authorized: false }) } });
    await rendered.enter(rendered.part("input"), "5");
    await rendered.commit(rendered.part("input"), "enter");
    expect(rendered.sent.map((each) => each.body)).toEqual([{ next: 6 }]);
  });
});

describe("`data` over a schema the page delivers", () => {
  it("is read through a local reference, an enum and a value type stated as integers", async () => {
    const schema = {
      type: "object",
      properties: { totals: { $ref: "#/$defs/S0" }, level: { type: "integer", enum: [1, 2] }, port: { type: "integer", "x-telo-type": "Telo.TcpPort" } },
      $defs: { S0: { type: "object", properties: { count: { type: "integer" }, next: { $ref: "#/$defs/S0" } } } },
    };
    const reads = ["data.totals.count + 1", "data.totals.next.count + 1", "data.level + 1", "data.port + 1"];
    const node = queryNode({ content: reads.map((read) => value(expressionOf(read))) }, { schema });
    rendered = await show([node], { answers: { "/api/account": () => json({ totals: { count: 1, next: { count: 2 } }, level: 1, port: 80 }) } });
    expect(drawn(rendered, "value")).toEqual(["2", "3", "2", "81"]);
  });
});

