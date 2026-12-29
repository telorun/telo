// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { boundTo, expressionOf } from "./delegated-support.js";
import { render, wireText, type Rendered } from "./harness.js";
import { address, formNode, memoryState, navigateTo, queryNode } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const minute = (index: number) => new Date(Date.UTC(2026, 10, 5, 10, index * 10)).toISOString();
const LOAD = [1, 2, null, 4, 5].flatMap((value, index) => [
  { host: "a", time: minute(index), value },
  { host: "b", time: minute(index), value: index + 2 },
]);
const loadRow = {
  type: "object",
  properties: { host: { type: "string", title: "Host" }, time: { type: "string", format: "date-time", title: "Time" }, value: { type: ["integer", "null"], title: "Load" } },
};
const SALES = [
  { region: "North", revenue: 40 },
  { region: "South", revenue: 25 },
];
const salesRow = { type: "object", properties: { region: { type: "string", title: "Region" }, revenue: { type: "integer", title: "Revenue" } } };

const row = (name: string) => boundTo("row", name);
const plot = (marks: unknown[], more: Record<string, unknown> = {}) => ({ kind: "Visualization.Plot", marks, ...more });
const lines = (more: Record<string, unknown> = {}) => plot([{ kind: "Visualization.LineMark", x: row("time"), y: row("value"), color: row("host") }], more);
const bars = (more: Record<string, unknown> = {}) => plot([{ kind: "Visualization.BarMark", x: row("region"), y: row("revenue") }], more);
const zoom = { selections: [{ kind: "Visualization.IntervalSelection", channel: "x", from: "from", to: "to" }] };
const pick = { selections: [{ kind: "Visualization.PointSelection", value: row("region"), parameter: "region" }] };

const chartNode = (chart: unknown, rows: unknown, schema: unknown, more: Record<string, unknown> = {}) => ({ type: "chart", chart, row: schema, rows, overlays: [], weekStart: "monday", fill: false, ...more });
const loadChart = (more: Record<string, unknown> = {}, node: Record<string, unknown> = {}) => chartNode(lines(more), { value: LOAD }, loadRow, node);
const salesChart = (more: Record<string, unknown> = {}, node: Record<string, unknown> = {}) => chartNode(bars(more), { value: SALES }, salesRow, node);

const show = async (children: unknown[], more: Record<string, unknown> = {}) => {
  rendered = await render({ path: "/", ...more, pages: { "/": { title: "Charts", query: { region: { type: "string" }, from: { type: "string" }, to: { type: "string" } }, children: children as never }, "/regions/{region}": { title: "Region", children: [] } } });
  // The engine is a chunk of its own.
  await act(async () => void (await import("../src/browser/chart/chart-view.js")));
  await rendered.settle();
  return rendered;
};
const key = (element: Element, name: string, init: KeyboardEventInit = {}) => act(async () => void element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init })));
const pointer = (element: Element, type: string, clientX: number, clientY = 60) => act(async () => void element.dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true })));
const picture = () => rendered!.part("chart-picture");
const said = () => picture().parentElement!.querySelector('[role="status"]')!.textContent;
const tooltip = () => rendered!.parts("chart-tooltip-entry").map((entry) => [...entry.querySelectorAll("span, strong")].map((each) => each.textContent));
/** Where the datum read stands. */
const readAt = () => ["cx", "cy"].map((name) => Number(rendered!.part("chart-focus").getAttribute(name))) as [number, number];
const choose = (label: string) => rendered!.click(rendered!.parts("menu-item").find((item) => item.textContent === label)!);
const drag = async (start: number, end: number) => {
  await pointer(picture(), "pointerdown", start);
  await pointer(picture(), "pointermove", end);
  await pointer(picture(), "pointerup", end);
};
const place = () => window.location.pathname;
const parameters = () => Object.fromEntries(new URLSearchParams(window.location.search));

describe("a chart", () => {
  it("draws the rows an answer holds, typed by their schema, beside the roots around it", async () => {
    const chart = chartNode(plot([{ kind: "Visualization.BarMark", x: row("region"), y: expressionOf("row.revenue + 1") }, { kind: "Visualization.RuleMark", y: boundTo("data", "goal"), label: wireText("Goal") }]), boundTo("data", "sales"), salesRow);
    const schema = { type: "object", properties: { goal: { type: "integer" }, sales: { type: "array", items: salesRow } } };
    await show([queryNode({ content: [chart] }, { url: address("/api/sales"), schema })], { answers: { "/api/sales": () => new Response(JSON.stringify({ goal: 30, sales: SALES }), { headers: { "content-type": "application/json" } }) } });
    await key(picture(), "ArrowRight");
    expect(said()).toContain("41");
    expect(picture().textContent).toContain("Goal");
  });

  it("keeps the room of a chart while its rows or its drawing function are read, the loading text in it", async () => {
    const read = queryNode({ loading: [{ type: "text", text: wireText("Reading"), fill: false }], content: [chartNode(bars(), boundTo("data", "sales"), salesRow)] }, { url: address("/api/sales") });
    const custom = plot([{ kind: "Visualization.CustomMark", mark: { module: { digest: "d".repeat(64), name: "slow.js" }, export: "dot", abi: "visualization_scene-1" }, channels: { x: { value: row("region") } }, props: {} }]);
    await show([read, chartNode(custom, { value: SALES }, salesRow)], { answers: { "/api/sales": () => new Promise(() => {}) }, loadModule: () => new Promise(() => {}) });
    expect(rendered!.parts("chart-frame").map((each) => each.textContent)).toEqual(["Reading", "Loading…"]);
    expect(rendered!.part("query").dataset.state).toBe("loading");
  });

  it("stands under its title, in whose row its menu is, and is named by it everywhere", async () => {
    const titled = { title: { ...wireText("Revenue in {$region}"), values: { region: boundTo("query", "region") } }, description: wireText("Per region") };
    await show([salesChart({}, titled), salesChart()], { path: "/?region=North" });
    const rows = rendered!.parts("chart-toolbar").map((each) => [...each.children].map((child) => `${child.localName}: ${child.textContent}`));
    expect(rows).toEqual([["h3: Revenue in North", "button: "], ["button: "]]);
    expect(rendered!.part("chart-toolbar").nextElementSibling!.textContent).toBe("Per region");
    expect(picture().getAttribute("aria-label")).toMatch(/^Revenue in North, /);
    expect(rendered!.part("chart-menu").getAttribute("aria-label")).toMatch(/^Revenue in North, /);
    await rendered!.click(rendered!.part("chart-menu"));
    await choose("Show as table");
    expect(rendered!.part("chart-table").getAttribute("aria-label")).toMatch(/^Revenue in North, /);
  });

  it("keeps its title with no rows, or rows that fail, and has no menu then", async () => {
    const title = wireText("Revenue");
    await show([chartNode(bars(), { value: [] }, salesRow, { title }), chartNode(bars(), expressionOf("[int('x')]"), salesRow, { title })]);
    expect(rendered!.parts("chart").map((each) => each.textContent)).toEqual(["RevenueNothing to show.", "RevenueUnavailable"]);
    expect(rendered!.parts("chart-menu")).toEqual([]);
  });

  it("draws its title once while its rows are read, fail, and stay after a failed refresh, read by a query of its own", async () => {
    const parameters = { type: "object", properties: { region: { type: "string" } } };
    const title = { ...wireText("Revenue in {$region}"), values: { region: boundTo("data", "region") } };
    const description = wireText("Per region");
    const own = queryNode({ content: [{ type: "text", style: "subheading", text: title, fill: false }], loading: [], failure: [] }, { id: "named", url: address("/api/parameters"), schema: parameters });
    const texts = [own, { type: "text", style: "muted", text: description, fill: false }];
    const sales = { type: "object", properties: { region: { type: "string" }, sales: { type: "array", items: salesRow } } };
    const read = queryNode(
      { loading: [...texts, { type: "text", text: wireText("Reading"), fill: false }], failure: [...texts.map((node) => ({ ...node, visible: expressionOf("data == null") })), { type: "text", text: wireText("Refused"), fill: false }], content: [chartNode(bars(), boundTo("data", "sales"), salesRow, { title, description })] },
      { url: address("/api/sales"), schema: sales, reloadOn: ["focus"] },
    );
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    let answer!: (response: Response) => void;
    const answers = { "/api/parameters": () => json({ region: "North" }), "/api/sales": () => new Promise<Response>((resolve) => void (answer = resolve)) };
    await show([read], { answers });
    const drawn = () => rendered!.part("query").textContent;
    const answered = async (response: Response) => {
      answer(response);
      await rendered!.settle();
    };
    expect(drawn()).toBe("Revenue in NorthPer regionReading");
    expect(rendered!.part("chart-frame").textContent).toBe("Reading");
    await answered(json({ error: { code: "ERR_DOWN", message: "Down" } }, 500));
    expect(drawn()).toBe("Revenue in NorthPer regionRefused");
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await answered(json({ region: "North", sales: SALES }));
    expect(picture()).toBeTruthy();
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await answered(json({ error: { code: "ERR_DOWN", message: "Down" } }, 500));
    expect(rendered!.part("query").dataset.state).toBe("stale");
    expect(drawn()!.split("Revenue in North").length).toBe(2);
    expect(drawn()).toContain("Refused");
  });

  it("goes with the rows it draws once they may no longer be read, or not be asked for, until others are read", async () => {
    let respond = (): Response | Promise<Response> => new Response(JSON.stringify({ sales: SALES }), { headers: { "content-type": "application/json" } });
    const rows = queryNode(
      { content: [chartNode(bars(), boundTo("data", "sales"), salesRow)], loading: [{ type: "text", text: "Reading", fill: false }], failure: [{ type: "text", text: "Refused", fill: false }] },
      { url: address("/api/sales/{region}", { region: boundTo("query", "region") }), query: { region: { type: "string" } }, schema: { type: "object" }, reloadOn: ["focus"] },
    );
    const links = Object.entries({ North: { region: { value: "North" } }, West: { region: { value: "West" } }, Nowhere: {} }).map(([label, query]) => ({ type: "link", text: label, to: navigateTo(address("/", {}, query)), button: null }));
    const seen = () => {
      const visible = (part: string) => rendered!.parts(part).filter((each) => each.closest('[style*="display: none"]') === null);
      return [rendered!.part("query").dataset.state, visible("chart-picture").length, visible("text").map((each) => each.textContent)];
    };
    const follow = async (next: typeof respond, label?: string) => {
      respond = next;
      if (label === undefined) await act(async () => void window.dispatchEvent(new Event("focus")));
      else await rendered!.click(rendered!.parts("link").find((each) => each.textContent === label)!);
      await rendered!.settle();
    };
    const answers = respond;
    const hangs = () => new Promise<Response>(() => {});
    await show([rows, ...links], { path: "/?region=North", answers: { "/api/sales": () => respond() } });
    expect(seen()).toEqual(["idle", 1, []]);
    await follow(() => new Response("{}", { status: 403 }));
    expect(seen()).toEqual(["error", 0, ["Refused"]]);
    await follow(hangs, "West");
    expect(seen()).toEqual(["error", 0, ["Refused"]]);
    await follow(answers, "North");
    expect(seen()).toEqual(["idle", 1, []]);
    await follow(hangs, "Nowhere");
    expect(seen()).toEqual(["error", 0, ["Refused"]]);
    await follow(hangs, "West");
    expect(seen()).toEqual(["loading", 0, ["Reading"]]);
  });

  it("draws beneath itself every text a failure writes, one equal to its title too", async () => {
    let up = true;
    const same = { type: "text", text: wireText("Revenue"), fill: false };
    const read = queryNode({ content: [salesChart({}, { title: wireText("Revenue") })], loading: [], failure: [same] }, { url: address("/api/sales"), schema: { type: "object" }, reloadOn: ["focus"] });
    await show([read], { answers: { "/api/sales": () => new Response("{}", { status: up ? 200 : 500, headers: { "content-type": "application/json" } }) } });
    up = false;
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await rendered!.settle();
    expect(rendered!.parts("text").map((each) => each.textContent)).toEqual(["Revenue", "Revenue"]);
  });

  it("reads every datum from the keyboard, series by series, and the values of every series there in its tooltip", async () => {
    await show([loadChart()]);
    await key(picture(), "ArrowRight");
    const first = said();
    expect(first).toContain("Host: a");
    expect(first).toContain("Load: 1");
    expect(tooltip()).toEqual([["a", "1"], ["b", "2"]]);
    const heard = new Set<string | null>();
    for (const series of ["Home", "ArrowDown"]) {
      await key(picture(), series);
      await key(picture(), "Home");
      for (let step = 0; step < 5; step++) {
        heard.add(said());
        await key(picture(), "ArrowRight");
      }
    }
    // Two series over five instants, one of them with a gap.
    expect(heard.size).toBe(9);
    await key(picture(), "Escape");
    expect(said()).toBe("");
    expect(rendered!.parts("chart-tooltip")).toEqual([]);
  });

  it("says in its tooltip which series has no value where the others have one", async () => {
    await show([loadChart()]);
    await key(picture(), "ArrowRight");
    await key(picture(), "ArrowDown");
    await key(picture(), "ArrowRight");
    await key(picture(), "ArrowRight");
    expect(tooltip()).toEqual([["a", "No value"], ["b", "4"]]);
  });

  it("heads its tooltip by the value alone where the axis has no heading, and by its heading where it has one", async () => {
    const heads = () => rendered!.parts("chart-tooltip-shared").map((line) => [...line.children].map((each) => each.textContent));
    await show([loadChart()]);
    await key(picture(), "ArrowRight");
    const [[heading, at]] = heads() as [[string, string]];
    expect(heading).toBe("Time");
    rendered!.unmount();
    await show([chartNode(plot([{ kind: "Visualization.LineMark", x: expressionOf("timestamp(row.time)"), y: row("value"), color: row("host") }]), { value: LOAD }, loadRow)]);
    await key(picture(), "ArrowRight");
    expect(heads()).toEqual([[at]]);
  });

  it("is as high as a figure needs, as high as its frame for a plot, and leaves a frame it fills alone", async () => {
    const figure = (more: Record<string, unknown> = {}) => chartNode({ kind: "Visualization.Stat", value: row("revenue") }, { value: SALES }, salesRow, more);
    await show([figure(), salesChart(), figure({ fill: true })]);
    const [stat, bars, filling] = rendered!.parts("chart-frame").map((frame) => [(frame as HTMLElement).style.height, frame.querySelector("svg")!.getAttribute("height")]);
    expect(stat).toEqual([`${stat![1]}px`, stat![1]]);
    expect(Number(stat![1])).toBeLessThan(100);
    expect(bars).toEqual(["260px", "260"]);
    expect(filling).toEqual(["", "260"]);
  });

  it("hides and shows a series from its legend entry, which says so", async () => {
    await show([loadChart()]);
    const entry = () => rendered!.parts("chart-legend-item").find((each) => each.getAttribute("aria-label") === "a")!;
    await rendered!.click(entry());
    expect(entry().getAttribute("aria-pressed")).toBe("false");
    await key(picture(), "ArrowRight");
    expect(said()).toContain("Host: b");
    await key(entry(), "Enter");
    expect(entry().getAttribute("aria-pressed")).toBe("true");
  });

  it("writes the stretch dragged over to the parameters its selection names, and clears it", async () => {
    await show([loadChart(zoom)]);
    await pointer(picture(), "pointerdown", 200);
    await pointer(picture(), "pointermove", 320);
    expect(rendered!.part("chart-brush")).toBeTruthy();
    await pointer(picture(), "pointerup", 320);
    const { from, to } = parameters();
    expect(Date.parse(from!)).toBeGreaterThan(Date.parse(minute(0)));
    expect(Date.parse(from!)).toBeLessThan(Date.parse(to!));
    expect(Date.parse(to!)).toBeLessThan(Date.parse(minute(4)));
    // Its own rows are as they were, so it marks what they were narrowed to.
    expect(rendered!.part("chart-brush")).toBeTruthy();
    await rendered!.click(rendered!.part("chart-clear"));
    expect(parameters()).toEqual({});
    expect(rendered!.parts("chart-brush")).toEqual([]);
  });

  it("brushes from the keyboard: Shift with the arrows marks a stretch, Enter writes it", async () => {
    await show([loadChart(zoom)]);
    await key(picture(), "ArrowRight");
    await key(picture(), "ArrowRight");
    await key(picture(), "ArrowRight", { shiftKey: true });
    await key(picture(), "Enter");
    const { from, to } = parameters();
    expect([Math.round((Date.parse(from!) - Date.parse(minute(1))) / 60_000), Math.round((Date.parse(to!) - Date.parse(minute(3))) / 60_000)]).toEqual([0, 0]);
  });

  it("writes the value pressed, fades the others, and clears it when it is pressed again", async () => {
    await show([salesChart(pick)]);
    await key(picture(), "ArrowRight");
    await key(picture(), "Enter");
    expect(parameters()).toEqual({ region: "North" });
    expect(said()).toMatch(/selected$/);
    expect(picture().querySelectorAll("[data-faded]").length).toBe(1);
    await key(picture(), "Enter");
    expect(parameters()).toEqual({});
    expect(picture().querySelectorAll("[data-faded]").length).toBe(0);
  });

  it("shows the value a form of the page starts with as selected, and writes an empty one to clear it", async () => {
    const controls = formNode("/unused", {
      id: "Test/controls",
      schema: { type: "object", properties: { region: { type: "string", default: "North" } } },
      record: null,
      unsaved: "discard",
      afterSubmit: "keep",
      state: memoryState([]),
      parameters: { region: "region" },
      fields: [{ type: "input", property: "region", label: "Region", description: null, labels: [], control: "auto" }],
    });
    const faded = () => picture().querySelectorAll("[data-faded]").length;
    const entered = () => (rendered!.part("input") as HTMLInputElement).value;
    await show([controls, salesChart(pick)]);
    expect([window.location.search, faded(), rendered!.part("chart-clear").textContent]).toEqual(["", 1, "Clear selection"]);
    await key(picture(), "ArrowRight");
    await key(picture(), "ArrowRight");
    await key(picture(), "Enter");
    expect([window.location.search, entered(), faded()]).toEqual(["?region=South", "South", 1]);
    await key(picture(), "Enter");
    expect([window.location.search, entered(), faded(), rendered!.parts("chart-clear")]).toEqual(["?region=", "", 0, []]);
    await rendered!.click(rendered!.part("form-reset"));
    await rendered!.click(rendered!.part("chart-clear"));
    expect([window.location.search, entered()]).toEqual(["?region=", ""]);
  });

  it("marks the instant read on one time chart on the page's others", async () => {
    await show([loadChart(), loadChart(), salesChart()]);
    const [first, second, sales] = rendered!.parts("chart-picture");
    await key(first!, "ArrowRight");
    const cursors = (chart: Element) => chart.querySelectorAll('[data-telo-part="chart-cursor"]').length;
    expect([first, second, sales].map((each) => cursors(each!))).toEqual([1, 1, 0]);
  });

  it("shows its values as a table, those of its overlays included", async () => {
    const releases = { row: { type: "object", properties: { at: { type: "string", format: "date-time", title: "Released" } } }, rows: { value: [{ at: minute(2) }] }, marks: [{ kind: "Visualization.RuleMark", x: row("at") }] };
    await show([loadChart({}, { overlays: [releases] })]);
    await rendered!.click(rendered!.part("chart-menu"));
    await rendered!.click(rendered!.parts("menu-item").find((item) => item.textContent === "Show as table")!);
    const [own, overlay] = [...rendered!.part("chart-table").querySelectorAll("table")].map((table) => [...table.querySelectorAll("tr")].map((line) => line.children.length));
    expect(own!.length).toBe(1 + LOAD.length);
    expect(overlay!.length).toBe(2);
    expect(rendered!.parts("chart-picture")).toEqual([]);
  });

  it("paints very many marks on a canvas beneath the picture, which still reads them", async () => {
    const many = Array.from({ length: 2000 }, (_, at) => ({ region: `Region ${at}`, revenue: at }));
    const points = plot([{ kind: "Visualization.PointMark", x: row("revenue"), y: row("revenue"), color: expressionOf("row.revenue % 2 == 0 ? 'even' : 'odd'") }]);
    await show([chartNode(points, { value: many }, salesRow)]);
    expect(rendered!.part("chart-frame").querySelectorAll("canvas").length).toBe(1);
    expect(picture().querySelectorAll("*").length).toBeLessThan(100);
    await key(picture(), "ArrowRight");
    expect(said()).toContain("Revenue: 0");
  });

  it("draws a chart that is a table as one, with every line of it", async () => {
    const quarters = { row: { type: "object", properties: { region: { type: "string" }, quarter: { type: "string" }, revenue: { type: "integer" } } }, rows: { value: ["Q1", "Q2"].flatMap((quarter) => Array.from({ length: 40 }, (_, at) => ({ region: `Region ${at}`, quarter, revenue: at }))) } };
    const pivot = { kind: "Visualization.PivotTable", rows: [{ value: row("region") }], columns: [{ value: row("quarter") }], values: [{ value: row("revenue") }] };
    await show([chartNode(pivot, quarters.rows, quarters.row)]);
    const table = rendered!.part("chart-table").querySelector("table")!;
    expect([...table.tBodies[0]!.rows].map((line) => line.cells[0]!.scope)).toEqual(Array(40).fill("row"));
    expect([...table.tBodies[0]!.rows[7]!.cells].map((cell) => cell.textContent)).toEqual(["Region 7", "7", "7"]);
    expect(table.tHead!.textContent).toContain("Q2");
    expect(rendered!.parts("chart-picture")).toEqual([]);
    await rendered!.click(rendered!.part("chart-menu"));
    expect(rendered!.parts("menu-item").map((item) => item.textContent)).toEqual(["Download as CSV", "Download as SVG"]);
  });

  it("draws the outlines of a map from the file they are served as, and says when that cannot be read", async () => {
    const country = (iso: string, west: number) => ({ type: "Feature", properties: { iso }, geometry: { type: "Polygon", coordinates: [[[west, 50], [west + 8, 50], [west + 8, 55], [west, 55], [west, 50]]] } });
    const map = (digest: string) => ({ kind: "Visualization.Plot", coordinates: { kind: "Visualization.GeographicCoordinates" }, marks: [{ kind: "Visualization.ShapeMark", shapes: { outlines: { digest: digest.repeat(64), name: "outlines.geojson" }, key: "iso" }, key: row("region"), color: row("revenue") }] });
    const rows = { value: [{ region: "PL", revenue: 3 }, { region: "DE", revenue: 5 }] };
    const file = (digest: string) => `/_telo/ui/assets/${digest.repeat(64)}/outlines.geojson`;
    await show([chartNode(map("a"), rows, salesRow), chartNode(map("b"), rows, salesRow)], {
      answers: { [file("a")]: () => new Response(JSON.stringify({ type: "FeatureCollection", features: [country("PL", 14), country("DE", 5)] })), [file("b")]: () => new Response("gone", { status: 404 }) },
    });
    await key(picture(), "ArrowRight");
    expect(said()).toContain("PL");
    expect(rendered!.part("error-code").textContent).toBe("ERR_UI_COMPONENT_LOAD_FAILED");
  });

  it("asks again for outlines that could not be loaded where a chart names them next", async () => {
    const outlines = { digest: "e".repeat(64), name: "outlines.geojson" };
    const map = { kind: "Visualization.Plot", coordinates: { kind: "Visualization.GeographicCoordinates" }, marks: [{ kind: "Visualization.ShapeMark", shapes: { outlines, key: "iso" }, key: row("region") }] };
    const country = { type: "Feature", properties: { iso: "PL" }, geometry: { type: "Polygon", coordinates: [[[14, 50], [22, 50], [22, 55], [14, 55], [14, 50]]] } };
    const drawn = (respond: () => Response) => show([chartNode(map, { value: [{ region: "PL", revenue: 3 }] }, salesRow)], { answers: { [`/_telo/ui/assets/${outlines.digest}/${outlines.name}`]: respond } });
    await drawn(() => new Response("", { status: 503 }));
    expect([rendered!.part("error-code").textContent, rendered!.requests.filter((each) => each.includes(outlines.digest)).length]).toEqual(["ERR_UI_COMPONENT_LOAD_FAILED", 1]);
    rendered!.unmount();
    await drawn(() => new Response(JSON.stringify({ type: "FeatureCollection", features: [country] })));
    expect([rendered!.parts("error-code"), rendered!.parts("chart-picture").length]).toEqual([[], 1]);
  });

  it("asks for every file it names at once, and for none outside the application's assets", async () => {
    const asked: string[] = [];
    const custom = (digest: string, name: string) => ({ kind: "Visualization.CustomMark", mark: { module: { digest, name }, export: "dot", abi: "visualization_scene-1" }, channels: { x: { value: row("region") } }, props: {} });
    const loadModule = (url: string) => {
      asked.push(url.split("/").at(-1)!);
      return new Promise<never>(() => {});
    };
    await show([salesChart({ marks: [custom("a".repeat(64), "one.js"), custom("b".repeat(64), "two.js")] }), salesChart({ marks: [custom("../../../files", "uploaded.js")] })], { loadModule });
    expect([asked, rendered!.part("error-code").textContent]).toEqual([["one.js", "two.js"], "ERR_UI_COMPONENT_LOAD_FAILED"]);
  });

  it("is drawn again, and follows its page, once an expression that failed holds a value", async () => {
    let answer: Record<string, unknown> = {};
    const parts = { rows: expressionOf("data.groups[0].rows"), timeZone: expressionOf("data.zones[0]"), domains: expressionOf("data.domains[0]") };
    const whole = { groups: [{ rows: SALES }], zones: ["UTC"], domains: [{ y: { min: 0, max: 100 } }] };
    const charts = Object.entries(parts).map(([name, binding]) => ({ ...salesChart(), ...(name === "rows" ? {} : { rows: expressionOf("data.groups[0].rows") }), [name]: binding }));
    const reads = async (next: Record<string, unknown>) => {
      answer = next;
      await act(async () => void window.dispatchEvent(new Event("focus")));
      await rendered!.settle();
    };
    const drawn = () => [rendered!.parts("chart-picture").length, rendered!.parts("value-error").length];
    await show([queryNode({ content: charts }, { url: address("/api/sales"), schema: { type: "object" }, reloadOn: ["focus"] })], { answers: { "/api/sales": () => new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } }) } });
    expect(drawn()).toEqual([0, 3]);
    await reads(whole);
    expect(drawn()).toEqual([3, 0]);
    await reads({ ...whole, zones: [], domains: [], groups: [] });
    expect(drawn()).toEqual([0, 3]);
    await reads(whole);
    expect(drawn()).toEqual([3, 0]);
    // The words of a chart are as large as where it now stands says.
    const style = document.createElement("style");
    style.textContent = 'body [data-telo-part="chart-frame"] { font-size: 23px }';
    document.head.append(style);
    await act(async () => document.body.setAttribute("data-theme", "large"));
    await rendered!.settle();
    expect(rendered!.parts("chart-picture").map((each) => each.querySelector("text")!.getAttribute("font-size"))).toEqual(["23", "23", "23"]);
    document.body.removeAttribute("data-theme");
    style.remove();
  });

  it("shows why it cannot be drawn in its place, and says so when there is nothing to draw", async () => {
    const logarithmic = { scales: { y: { kind: "Visualization.LogarithmicScale" } } };
    await show([
      chartNode(bars(logarithmic), { value: [{ region: "North", revenue: 0 }] }, salesRow),
      chartNode({ kind: "Acme.Unknown" }, { value: SALES }, salesRow),
      chartNode(bars(), { value: [] }, salesRow),
      chartNode(bars(), expressionOf("[int('x')]"), salesRow),
      chartNode(bars({ facet: { column: row("region") } }), { value: Array.from({ length: 401 }, (_, index) => ({ region: `Region ${index}`, revenue: 1 })) }, salesRow),
      chartNode(plot([{ kind: "Visualization.PointMark", x: row("region"), y: expressionOf("size(range(1000000000))") }]), { value: SALES }, salesRow),
    ]);
    expect(rendered!.parts("error-code").map((each) => each.textContent)).toEqual(["ERR_VISUALIZATION_SCALE_MISMATCH", "ERR_UI_CHART_FAILED", "ERR_VISUALIZATION_LIMIT_EXCEEDED", "ERR_VISUALIZATION_LIMIT_EXCEEDED"]);
    expect(rendered!.parts("error-message").slice(2).map((each) => each.textContent)).toEqual([
      "The plot has 401 panels, and a chart is drawn with at most 400. Repeat it by a channel with fewer values.",
      "The expressions of the chart cost more than the 1002000 units it is drawn with at most. Compute less in them, or in the query the rows come from.",
    ]);
    expect(rendered!.parts("chart").map((each) => each.dataset.state)).toEqual(["error", "error", "idle", "error", "error"]);
    expect(rendered!.part("chart-empty").textContent).toBe("Nothing to show.");
    expect(rendered!.parts("value-error").length).toBe(1);
  });

  it("draws a published function once its module is loaded, and refuses one written against another contract", async () => {
    const custom = (abi: string) => plot([{ kind: "Visualization.CustomMark", mark: { module: { digest: "c".repeat(64), name: "marks.js" }, export: "dot", abi }, channels: { x: { value: row("region") }, y: { value: row("revenue") } }, props: { word: "here" } }]);
    const dot = ({ rows, scales, props }: any) => rows.map((each: any, datum: number) => ({ type: "text", datum, x: scales.x(each.x), y: scales.y(each.y), text: props.word }));
    await show([chartNode(custom("visualization_scene-1"), { value: SALES }, salesRow), chartNode(custom("visualization_scene-0"), { value: SALES }, salesRow)], { loadModule: async () => ({ dot }) });
    expect(picture().textContent).toContain("herehere");
    expect(rendered!.part("error-code").textContent).toBe("ERR_UI_COMPONENT_ABI_UNSUPPORTED");
  });

  describe("whose data lead somewhere", () => {
    const to = navigateTo(address("/regions/{region}", { region: row("region") }));

    it("opens the place of the row read from the keyboard, and of the row of a bar pressed", async () => {
      await show([salesChart({}, { to })]);
      await key(picture(), "ArrowRight");
      await key(picture(), "Enter");
      expect(place()).toBe("/regions/North");
      rendered!.unmount();
      await show([salesChart({}, { to })]);
      await key(picture(), "ArrowRight");
      await key(picture(), "ArrowRight");
      const south = readAt();
      await pointer(picture(), "pointermove", ...south);
      expect((picture() as HTMLElement).style.cursor).toBe("pointer");
      await pointer(picture(), "click", ...south);
      expect(place()).toBe("/regions/South");
    });

    it("opens nothing for a datum of several rows, a rule or an overlay's mark, which do not look pressable", async () => {
      const spread = plot([{ kind: "Visualization.BoxPlotMark", x: expressionOf("'All'"), y: row("revenue") }, { kind: "Visualization.RuleMark", y: { value: 30 } }]);
      const overlay = { row: salesRow, rows: { value: [{ region: "All", revenue: 35 }] }, marks: [{ kind: "Visualization.PointMark", x: row("region"), y: row("revenue") }] };
      await show([chartNode(spread, { value: SALES }, salesRow, { to, overlays: [overlay] })]);
      const heard = new Set<string | null>();
      for (const step of ["Home", ...Array(6).fill("ArrowRight"), "ArrowDown", "ArrowDown"]) {
        await key(picture(), step);
        heard.add(said());
        await key(picture(), "Enter");
        const at = readAt();
        await pointer(picture(), "pointermove", ...at);
        expect((picture() as HTMLElement).style.cursor).toBe("");
        await pointer(picture(), "click", ...at);
      }
      expect([place(), rendered!.parts("menu-item").length]).toEqual(["/", 0]);
      expect(heard.size).toBe(3);
    });

    it("leads from the lines of its table", async () => {
      await show([salesChart({}, { to })]);
      await rendered!.click(rendered!.part("chart-menu"));
      await choose("Show as table");
      const links = [...rendered!.part("chart-table").querySelectorAll("a")];
      expect(links.map((link) => link.getAttribute("href"))).toEqual(["/regions/North", "/regions/South"]);
    });

    it("asks which where a press could also select, and does the one chosen", async () => {
      await show([salesChart(pick, { to })]);
      const ask = async () => {
        await key(picture(), "ArrowRight");
        await key(picture(), "Enter");
        return rendered!.parts("menu-item").map((item) => item.textContent);
      };
      expect(await ask()).toEqual(["Select", "Open"]);
      expect(parameters()).toEqual({});
      await choose("Select");
      expect([place(), parameters()]).toEqual(["/", { region: "North" }]);
      // The focus is back on the picture, which reads on where it was left.
      await key(picture(), "Enter");
      expect(rendered!.parts("menu-item").map((item) => item.textContent)).toEqual(["Clear selection", "Open"]);
      await choose("Clear selection");
      expect([place(), parameters()]).toEqual(["/", {}]);
      await key(picture(), "Home");
      await key(picture(), "Enter");
      await choose("Open");
      expect(place()).toBe("/regions/North");
    });
  });

  describe("whose parameters are typed", () => {
    const wrong = plot([{ kind: "Visualization.BarMark", x: row("region"), y: row("revenue") }], { selections: [{ kind: "Visualization.PointSelection", value: row("revenue"), parameter: "region" }] });
    const numbers = { selections: [{ kind: "Visualization.IntervalSelection", channel: "x", from: "from", to: "to" }] };
    const amounts = (from: unknown, to: unknown) =>
      chartNode(plot([{ kind: "Visualization.PointMark", x: row("revenue"), y: row("revenue") }], numbers), { value: SALES }, salesRow, { parameters: { from, to } });

    it("refuses a value of another type in words above the chart, writing nothing", async () => {
      await show([chartNode(wrong, { value: SALES }, salesRow, { parameters: { region: { type: "string" } } })]);
      await key(picture(), "ArrowRight");
      await key(picture(), "Enter");
      expect(rendered!.part("error-code").textContent).toBe("ERR_UI_CHART_SELECTION_INVALID");
      expect(rendered!.part("chart").textContent).toContain("This chart selects a number, and `region` takes text.");
      expect([parameters(), rendered!.parts("chart-picture").length]).toEqual([{}, 1]);
    });

    it("refuses a value its parameter does not admit until the next one it does", async () => {
      await show([salesChart(pick, { parameters: { region: { type: "string", enum: ["South"] } } })]);
      await key(picture(), "ArrowRight");
      await key(picture(), "Enter");
      expect(rendered!.part("chart").textContent).toContain("`region` does not take North.");
      expect(parameters()).toEqual({});
      await key(picture(), "ArrowRight");
      await key(picture(), "Enter");
      expect([parameters(), rendered!.parts("error-code").length]).toEqual([{ region: "South" }, 0]);
    });

    it("writes the ends of a stretch as whole numbers where its parameters hold those", async () => {
      await show([amounts({ type: "integer" }, { type: "integer" })]);
      await drag(200, 330);
      const { from, to } = parameters();
      expect([from, to].map((end) => /^\d+$/.test(end!))).toEqual([true, true]);
      expect(Number(from)).toBeLessThan(Number(to));
    });

    it("writes neither end where one is refused", async () => {
      await show([amounts({ type: "integer" }, { type: "integer", maximum: 1 })]);
      await drag(200, 330);
      expect([parameters(), rendered!.part("error-code").textContent]).toEqual([{}, "ERR_UI_CHART_SELECTION_INVALID"]);
    });

    it("writes the ends of a stretch of instants as the nearest days of its zone where its parameters hold those", async () => {
      const day = (at: string) => ({ host: "a", time: at, value: 1 });
      const days = [day("2026-11-01T00:00:00Z"), day("2026-11-11T00:00:00Z")];
      const date = { type: "string", format: "date" };
      const domains = { value: { time: { min: days[0]!.time, max: days[1]!.time } } };
      const brush = async (more: Record<string, unknown>) => {
        await show([chartNode(lines(zoom), { value: days }, loadRow, { timeZone: { value: "UTC" }, domains, ...more })]);
        await drag(215, 330);
        const { from, to } = parameters();
        window.history.replaceState(null, "", "/");
        return [from!, to!];
      };
      const nearest = (await brush({})).map((instant) => new Date(Math.round(Date.parse(instant) / 86_400_000) * 86_400_000).toISOString().slice(0, 10));
      rendered!.unmount();
      expect(await brush({ parameters: { from: date, to: date } })).toEqual(nearest);
    });
  });

  it("draws an axis as far as its scale or its page asks, and as far as its data where neither does", async () => {
    const asked = (min: number) => plot([{ kind: "Visualization.BarMark", x: row("region"), y: row("revenue") }], { scales: { y: { kind: "Visualization.LinearScale", domain: { min: { value: min }, max: { value: 400 } } } } });
    await show([chartNode(asked(0), { value: SALES }, salesRow), chartNode(bars(), { value: SALES }, salesRow, { domains: { value: { revenue: { min: null, max: 400 } } } }), salesChart()]);
    const tops = rendered!.parts("chart-picture").map((each) => [...each.querySelectorAll("text")].some((text) => text.textContent === "400"));
    expect(tops).toEqual([true, true, false]);
  });

  it("narrows an axis that follows the address to the stretch brushed, and covers its data without one", async () => {
    const following = { scales: { x: { kind: "Visualization.TimeScale", domain: { min: boundTo("query", "from"), max: boundTo("query", "to") } } } };
    await show([loadChart({ ...zoom, ...following })]);
    const ticks = () => [...picture().querySelectorAll("text")].map((each) => each.textContent);
    const whole = ticks();
    await drag(200, 320);
    expect(Object.keys(parameters())).toEqual(["from", "to"]);
    expect(ticks()).not.toEqual(whole);
    expect([rendered!.parts("chart-brush").length, rendered!.part("chart-clear").textContent]).toEqual([0, "Reset zoom"]);
    await rendered!.click(rendered!.part("chart-clear"));
    expect(ticks()).toEqual(whole);
  });

  it("offers to reset the zoom while the address holds a stretch of its axis, never for a period the page is set to", async () => {
    const offered = async (search: string, chart = loadChart(zoom)) => {
      await show([chart], { path: `/${search}` });
      const labels = rendered!.parts("chart-clear").map((each) => each.textContent);
      rendered!.unmount();
      rendered = undefined;
      return labels;
    };
    const stretch = `?from=${minute(1)}&to=${minute(3)}`;
    const amounts = chartNode(plot([{ kind: "Visualization.PointMark", x: row("revenue"), y: row("revenue") }], zoom), { value: SALES }, salesRow);
    const categories = chartNode(bars(zoom), { value: SALES }, salesRow);
    expect(await offered(stretch)).toEqual(["Reset zoom"]);
    // Off the axis drawn, and over no rows at all, it is a stretch still.
    expect(await offered("?from=2026-11-01T00:00:00Z&to=2026-11-02T00:00:00Z")).toEqual(["Reset zoom"]);
    expect(await offered(stretch, chartNode(lines(zoom), { value: [] }, loadRow))).toEqual(["Reset zoom"]);
    expect(await offered("?from=26&to=39", amounts)).toEqual(["Reset zoom"]);
    expect(await offered("?from=North&to=South", categories)).toEqual(["Reset zoom"]);
    for (const search of ["?from=thisMonth&to=thisMonth", "?from=&to=", `?from=${minute(1)}&to=`, `?from=${minute(1)}`]) expect(await offered(search)).toEqual([]);
    expect(await offered("?from=thisMonth&to=thisMonth", amounts)).toEqual([]);
    expect(await offered("?from=thisMonth&to=thisMonth", chartNode(lines(zoom), { value: [] }, loadRow))).toEqual([]);
  });

  it("draws a target line while the address holds its target, and the chart without it otherwise", async () => {
    const goal = { kind: "Visualization.RuleMark", x: boundTo("query", "from"), label: "Goal" };
    await show([loadChart({ ...zoom, marks: [{ kind: "Visualization.PointMark", x: row("time"), y: row("value") }, goal] })]);
    const labelled = () => [...picture().querySelectorAll("text")].some((each) => each.textContent === "Goal");
    expect(labelled()).toBe(false);
    await drag(200, 320);
    expect(labelled()).toBe(true);
  });

  it("selects nothing where the value pressed is null", async () => {
    const byHost = plot([{ kind: "Visualization.BarMark", x: row("time"), y: row("value") }], { selections: [{ kind: "Visualization.PointSelection", value: row("host"), parameter: "region" }] });
    await show([chartNode(byHost, { value: [{ host: null, time: minute(0), value: 4 }] }, loadRow)]);
    await key(picture(), "ArrowRight");
    await key(picture(), "Enter");
    expect([said() !== "", parameters()]).toEqual([true, {}]);
  });
});
