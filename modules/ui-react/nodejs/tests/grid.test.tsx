// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { boundTo } from "./delegated-support.js";
import { FakeIntersections } from "./intersections.js";
import { address, navigateTo, queryNode } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
  FakeIntersections.all = [];
});

const text = (label: string, extra: Record<string, unknown> = {}) => ({ type: "text", text: label, ...extra });
const cell = (content: Record<string, unknown>, columns = 12, compactColumns = 12) => ({ columns, compactColumns, content });
const grid = (...cells: ReturnType<typeof cell>[]) => ({ type: "grid", cells });
/** Each cell of the grid that is laid out: no wrapper between it and the grid hides it. */
const laidOut = (r: Rendered) => {
  const hidden = (element: HTMLElement | null): boolean => element !== null && element.dataset.teloPart !== "grid" && (element.style.display === "none" || hidden(element.parentElement));
  return r.parts("grid-cell").filter((each) => !hidden(each)).map((each) => each.textContent);
};

describe("a grid", () => {
  it("gives each cell the span in force at the viewport's width, in a surface drawn outside the application too", async () => {
    const surface = { type: "drawer", side: "end", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } };
    const open = { type: "openPage", href: address("/detail"), surface };
    const spans = () => rendered!.parts("grid-cell").map((each) => each.dataset.columns);
    rendered = await render({
      path: "/",
      narrow: true,
      pages: {
        "/": { title: "Home", children: [{ type: "link", text: "Open", to: open }] as never },
        "/detail": { title: "Detail", children: [grid(cell(text("A"), 8, 6), cell(text("B"), 4, 6))] as never },
      },
    });
    await rendered.click(rendered.part("link"));
    expect([rendered.part("grid").closest('[data-telo-part="surface"]') !== null, spans()]).toEqual([true, ["6", "6"]]);
    await rendered.setNarrow(false);
    expect(spans()).toEqual(["8", "4"]);
  });

  it("lays out no cell whose content is hidden, by one condition or two stacked, and takes it back keeping what it drew", async () => {
    const unless = (name: string) => ({ expression: `!has(query.${name})` });
    const stacked = { type: "box", press: null, visible: unless("outer"), children: [text("C", { visible: unless("inner") })] };
    const toggle = (label: string, query: Record<string, unknown>) => ({ type: "link", text: label, to: navigateTo(address("/", {}, query)) });
    rendered = await render({
      path: "/",
      pages: {
        "/": {
          title: "Home",
          query: { one: { type: "string" }, outer: { type: "string" }, inner: { type: "string" } },
          children: [
            grid(cell(text("A")), cell(text("B", { visible: unless("one") })), cell(stacked)),
            toggle("Hide B", { one: { value: "1" } }),
            toggle("Hide C inside", { inner: { value: "1" } }),
            toggle("Hide C outside", { outer: { value: "1" } }),
            toggle("All", {}),
          ] as never,
        },
      },
    });
    const [hideB, hideInner, hideOuter, all] = rendered.parts("link");
    const cells = rendered.parts("grid-cell");
    const seen: (string | null)[][] = [laidOut(rendered)];
    for (const link of [hideB, hideInner, hideOuter, all]) {
      await rendered.click(link);
      seen.push(laidOut(rendered));
    }
    expect(seen).toEqual([["A", "B", "C"], ["A", "C"], ["A", "B"], ["A", "B"], ["A", "B", "C"]]);
    expect(rendered.parts("grid-cell")).toEqual(cells);
  });

  it("keeps the cell of what a changed answer still holds, whatever its place and width, and reads only what is new", async () => {
    const said = { type: "text", text: { text: "Waiting", context: null, lang: "en", computed: false }, fill: false };
    const reading = (id: string) => queryNode({ content: [said], loading: [], failure: [] }, { id: "queue", url: address(`/api/queue/${id}`), schema: { type: "object" } });
    const go = (label: string) => ({ type: "link", text: label, to: navigateTo(address("/", {}, { queue: { value: label } })) });
    const listed: Record<string, string[]> = { ord: ["orders", "records"], or: ["mail", "orders", "records"] };
    const answered = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    rendered = await render({
      path: "/?queue=or",
      answers: {
        "/api/view": ({ url }) => answered({ children: [{ ...grid(...listed[url.searchParams.get("queue")!]!.map((id, at) => cell(reading(id), at === 0 ? 12 : 6))), fill: false }] }),
        "/api/queue": () => answered({}),
      },
      pages: { "/": { title: "Home", query: { queue: { type: "string" } }, children: [{ type: "fragment", url: address("/api/view", {}, { queue: boundTo("query", "queue") }), fill: false }, go("ord")] as never } },
    });
    const reads = () => rendered!.requests.filter((each) => each.startsWith("GET /api/queue"));
    const cells = () => rendered!.parts("grid-cell");
    const [, orders, records] = cells();
    expect(reads()).toEqual(["GET /api/queue/mail", "GET /api/queue/orders", "GET /api/queue/records"]);
    await rendered.click(rendered.parts("link").at(-1)!);
    expect([cells(), cells().map((each) => each.dataset.columns), reads().length]).toEqual([[orders, records], ["12", "6"], 3]);
  });

  it("reads what a cell holds only while the cell is near the viewport, catching up once when it returns", async () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersections;
    const reading = (id: string) => queryNode({ content: [text(id)] }, { id, url: address(`/api/${id}`, {}, { region: boundTo("query", "region") }), query: { region: { type: "string" } }, schema: { type: "object" } });
    const answered = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    const go = (region: string) => ({ type: "link", text: region, to: navigateTo(address("/", {}, { region: { value: region } })) });
    rendered = await render({
      path: "/",
      answers: { "/api/top": answered, "/api/below": answered },
      pages: { "/": { title: "Home", children: [go("North"), go("South"), grid(cell(reading("top")), cell(reading("below")))] as never } },
    });
    const reads = () => rendered!.requests.filter((each) => each.startsWith("GET /api/"));
    const [top, below] = rendered.parts("grid-cell");
    const [north, south] = rendered.parts("link").filter((each) => ["North", "South"].includes(each.textContent!));
    await FakeIntersections.show(top!, true, rendered);
    await FakeIntersections.show(below!, false, rendered);
    expect(reads()).toEqual(["GET /api/top"]);
    await FakeIntersections.show(below!, true, rendered);
    expect(reads()).toEqual(["GET /api/top", "GET /api/below"]);
    await FakeIntersections.show(below!, false, rendered);
    await rendered.click(north!);
    await rendered.click(south!);
    expect(reads().slice(2)).toEqual(["GET /api/top?region=North", "GET /api/top?region=South"]);
    await FakeIntersections.show(below!, true, rendered);
    expect(reads().slice(4)).toEqual(["GET /api/below?region=South"]);
  });
});
