// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { readsResult } from "../src/browser/mutation-call.js";
import { render, type Rendered } from "./harness.js";
import { address, dialogSurface, listColumn, navigateTo, openPageAt } from "./spec-nodes.js";
import { wireText } from "./ui-texts.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

const author = address("/authors/{id}", { id: { value: "ada" } });
/** A press named by a text over a value of its own. */
const pressing = (to: unknown) => ({ to, label: { ...wireText("Open {$who}"), values: { who: { value: "Ada" } } } });

const pages = {
  "/": { title: "Home", children: [] },
  "/authors/{id}": { title: "Author", children: [{ type: "text", text: "The author page" }] },
};

describe("a pressed node", () => {
  it("draws its press as its first child: an empty link to the destination's address named exactly by the label, the node's own content after it", async () => {
    const pressed = (type: string) => ({ type, press: pressing(navigateTo(author)), children: [{ type: "text", text: "Ada" }, { type: "link", text: "Profile", to: navigateTo(author) }] });
    rendered = await render({ path: "/", pages: { ...pages, "/": { title: "Home", children: ["box", "stack", "columns", "card"].map(pressed) } } });
    for (const type of ["box", "stack", "columns", "card"]) {
      const node = rendered.part(type);
      const press = node.firstElementChild as HTMLElement;
      expect([press.tagName, press.getAttribute("data-telo-part"), press.getAttribute("href"), press.getAttribute("aria-label"), press.textContent]).toEqual([
        "A",
        "press",
        "/authors/ada",
        "Open Ada",
        "",
      ]);
      expect(node.querySelectorAll('[data-telo-part="press"]')).toHaveLength(1);
    }
    expect(rendered.parts("box")[0].querySelector('[data-telo-part="link"]')?.textContent).toBe("Profile");
    expect(await rendered.click(rendered.parts("press")[0])).toBe(true);
    expect(rendered.part("text").textContent).toBe("The author page");
  });

  it("draws no press where none is written", async () => {
    rendered = await render({ path: "/", pages: { ...pages, "/": { title: "Home", children: [{ type: "box", press: null, children: [{ type: "text", text: "Ada" }] }] } } });
    expect(rendered.parts("press")).toEqual([]);
  });
});

describe("a record leading to the page open over it", () => {
  it("is selected while that page is open, and a link opening it is current", async () => {
    const rows = [{ id: "ada", name: "Ada" }, { id: "alan", name: "Alan" }];
    const list = {
      type: "list",
      rows: { value: rows },
      rowActionsDisplay: "auto",
      columns: [listColumn("Name", { value: boundTo("row", "name"), present: { type: "string" }, to: openPageAt(address("/authors/{id}", { id: boundTo("row", "id") }), dialogSurface, false) })],
    };
    rendered = await render({ path: "/", pages: { ...pages, "/": { title: "Home", children: [list] } } });
    const selected = () => rendered!.parts("table-row").map((row) => row.getAttribute("data-selected"));
    expect(selected()).toEqual([null, null]);
    await rendered.click(rendered.parts("link").find((each) => each.textContent === "Ada") as Element);
    expect(rendered.part("surface-title").textContent).toBe("Author");
    expect(selected()).toEqual(["true", null]);
    expect(rendered.parts("link").find((each) => each.textContent === "Ada")?.getAttribute("aria-current")).toBe("page");
    await rendered.escape();
    expect(selected()).toEqual([null, null]);
  });
});

describe("a pressed card", () => {
  const opening = openPageAt(address("/authors/{id}", { id: { value: "ada" } }), { type: "popover", side: "bottom", align: "start", address: { name: "who" }, dismiss: { escape: true, outside: true } }, false);
  const card = { type: "card", press: pressing(opening), children: [{ type: "text", text: "Ada" }] };

  it("is what a popover opened from the address stands against, and marks the record holding it selected", async () => {
    const list = { type: "list", rows: { value: [{ id: "ada" }] }, rowActionsDisplay: "auto", columns: [{ header: "Who", content: card }] };
    rendered = await render({ path: "/?_telo.open.who=%2Fauthors%2Fada", pages: { ...pages, "/": { title: "Home", children: [card] } } });
    expect(rendered.part("surface").getAttribute("data-surface")).toBe("popover");
    rendered.unmount();
    rendered = await render({ path: "/", pages: { ...pages, "/": { title: "Home", children: [list] } } });
    await rendered.click(rendered.part("press"));
    expect(rendered.part("table-row").getAttribute("data-selected")).toBe("true");
  });
});

describe("what reads a call's answer", () => {
  it("counts a destination reading `result` at a link, a menu item, a value, a time, a list column and a box's or card's press, and the values of a press's label", () => {
    const reading = address("/projects/{id}", { id: boundTo("result", "id") });
    const fixed = address("/projects");
    const text = wireText("Open");
    const nodes = (to: unknown, label: unknown = text) => [
      { type: "link", text, to },
      { type: "menu", text, items: [{ type: "link", text, to }] },
      { type: "value", value: { value: 1 }, to },
      { type: "time", value: { value: "2026-11-05" }, to },
      { type: "list", rows: { value: [] }, columns: [listColumn(text, { value: { value: 1 }, to })] },
      { type: "box", press: { to, label }, children: [] },
      { type: "card", press: { to, label }, children: [] },
    ];
    expect(nodes(navigateTo(reading)).map(readsResult)).toEqual([true, true, true, true, true, true, true]);
    expect(nodes(navigateTo(fixed)).map(readsResult)).toEqual([false, false, false, false, false, false, false]);
    expect(readsResult({ type: "stack", press: { to: navigateTo(fixed), label: { ...text, values: { id: boundTo("result", "id") } } }, children: [] })).toBe(true);
  });

  it("counts a chart whose title the answer fills", () => {
    const chart = { type: "chart", chart: { kind: "Visualization.Stat", value: boundTo("row", "count") }, row: {}, rows: { value: [] }, overlays: [], weekStart: "monday" };
    const title = { message: ["Order"], lang: "en", values: { id: boundTo("result", "id") } };
    expect([chart, { ...chart, title }].map(readsResult)).toEqual([false, true]);
  });

  it("counts a time drawn in a zone the answer holds", () => {
    expect(readsResult({ type: "time", value: { value: "2026-11-05T09:00:00Z" }, timeZone: boundTo("result", "zone") })).toBe(true);
    const inCell = (content: Record<string, unknown>) => ({ type: "grid", cells: [{ columns: 12, compactColumns: 12, content }] });
    expect(readsResult(inCell({ type: "time", value: boundTo("result", "at") }) as never)).toBe(true);
    expect(readsResult(inCell({ type: "time", value: { value: "2026-11-05T09:00:00Z" } }) as never)).toBe(false);
    expect(readsResult({ type: "time", value: { value: "2026-11-05T09:00:00Z" }, timeZone: { value: "Europe/Warsaw" } })).toBe(false);
  });
});
