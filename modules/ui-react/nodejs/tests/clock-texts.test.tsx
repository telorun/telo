// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expressionOf } from "./delegated-support.js";
import { CommandNode, CommandsContext } from "../src/browser/command-node.js";
import { RootsContext } from "../src/browser/renderer-context.js";
import { documentRoots } from "../src/browser/scope.js";
import { render, type Rendered } from "./harness.js";
import { address, buttonOf, call, formNode, memoryState, navigateTo, reportSchema } from "./spec-nodes.js";
import { wireText } from "./ui-texts.js";

let rendered: Rendered | undefined;
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] }));
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.useRealTimers();
});

const AT_4 = "2026-11-06T10:00:04Z";
const late = expressionOf(`clock.now >= timestamp("${AT_4}")`);
/** A text that says `early` until the fourth second and `late` from it. */
const timed = { ...wireText("{$when}"), values: { when: expressionOf(`clock.now >= timestamp("${AT_4}") ? 'late' : 'early'`) } };
const schema = { type: "object", properties: {} };
const pass = async (r: Rendered, ms: number) => {
  await act(async () => vi.advanceTimersByTime(ms + 50));
  await r.settle();
};

interface Place {
  name: string;
  children: unknown[];
  /** What the place draws now. */
  read(r: Rendered): string;
  /** What to do before the first read. */
  open?(r: Rendered): Promise<void>;
  before: string;
  after: string;
}

const places: Place[] = [
  {
    name: "a form field's `visible`",
    children: [
      formNode("/unused", {
        id: "Test/report",
        schema: { type: "object", properties: reportSchema.properties },
        record: null,
        fields: [
          { type: "input", property: "month", label: "Month", control: "auto" },
          { type: "input", property: "copies", label: "Copies", control: "auto", visible: late },
        ],
        state: memoryState(["month", "copies"]),
      }),
    ],
    read: (r) => String(r.parts("input").length),
    before: "1",
    after: "2",
  },
  {
    name: "a call's label",
    children: [buttonOf(call("/api/x", timed as never, schema, { inputs: {} }))],
    read: (r) => r.part("button").textContent ?? "",
    before: "early",
    after: "late",
  },
  {
    name: "a confirmation's title",
    children: [buttonOf(call("/api/x", "Go", schema, { inputs: {}, confirm: timed }))],
    open: async (r) => void (await r.click(r.part("button"))),
    read: () => document.querySelector('[data-surface="confirmation"]')?.textContent?.includes("late") ? "late" : document.querySelector('[data-surface="confirmation"]')?.textContent?.includes("early") ? "early" : "",
    before: "early",
    after: "late",
  },
  {
    name: "a menu node's item text and `visible`",
    children: [{ type: "menu", text: "Menu", items: [{ type: "link", text: timed, to: navigateTo(address("/")) }, { type: "link", text: "Later", to: navigateTo(address("/")), visible: late }] }],
    read: (r) => r.parts("nav-item").map((item) => item.textContent).join("|"),
    open: async (r) => void (await r.click(r.part("nav-toggle"))),
    before: "early",
    after: "late|Later",
  },
  {
    name: "a container's `press.label`",
    children: [{ type: "stack", press: { to: navigateTo(address("/")), label: timed }, children: [] }],
    read: (r) => r.part("press").getAttribute("aria-label") ?? "",
    before: "early",
    after: "late",
  },
];

describe("a place drawing a value that reads `clock`", () => {
  it.each(places.map((place) => [place.name, place] as const))("%s is drawn again on the tick that changes its outcome", async (_name, place) => {
    vi.setSystemTime(new Date("2026-11-06T10:00:00Z"));
    rendered = await render({ path: "/", timeZone: "UTC", answers: {}, pages: { "/": { title: "Clock", children: place.children as never } }, navigation: { items: [], placement: { type: "header", compact: { type: "overlay", surface: { type: "drawer", side: "start", size: "medium", modal: true, dismiss: { escape: true, outside: true, closeButton: true } } } } } } as never);
    await place.open?.(rendered);
    expect(place.read(rendered)).toBe(place.before);
    await pass(rendered, 3_000);
    expect(place.read(rendered)).toBe(place.before);
    await pass(rendered, 2_000);
    expect(place.read(rendered)).toBe(place.after);
  });
});

describe("a command node", () => {
  it("is drawn again on the tick that changes its text", async () => {
    vi.setSystemTime(new Date("2026-11-06T10:00:00Z"));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const node = { command: { root: "chat", path: ["export"] }, text: timed, button: { type: "text" } } as never;
    const roots = documentRoots(undefined, { chat: { export: { offered: true, enabled: true } } });
    await act(async () => root.render(createElement(CommandsContext.Provider, { value: { "chat.export": { glyph: "go", run: () => {} } as never } }, createElement(RootsContext.Provider, { value: roots }, createElement(CommandNode, { node })))));
    const shown = () => container.querySelector('[data-telo-part="command"]')?.textContent;
    expect(shown()).toBe("early");
    await act(async () => vi.advanceTimersByTime(5_050));
    expect(shown()).toBe("late");
    await act(async () => root.unmount());
    container.remove();
  });
});
