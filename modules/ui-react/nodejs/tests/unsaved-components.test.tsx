// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { useHost } from "../src/browser/host.js";
import { loadFixtureComponents, render, type Rendered } from "./harness.js";
import { address, component, dialogSurface, listingNode, navigateTo, recordPresses, todos } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

const notepad = component("Notepad");
const drawer = { type: "drawer", side: "end", size: "lg", modal: true, dismiss: { escape: true, outside: true, closeButton: true } };
/** Beside the page, so another record can be opened while it is. */
const panel = { type: "panel", side: "end", size: "sm", dismiss: { escape: true, closeButton: true } };
const link = (text: string, to: ReturnType<typeof address>) => ({ type: "link", text, to: navigateTo(to) });

const show = (path: string, surface: Record<string, unknown> = dialogSurface) =>
  render({
    path,
    loadModule: loadFixtureComponents,
    collections: { "/api/todos": todos },
    pages: {
      "/": { title: "Todos", children: [listingNode(recordPresses(surface))] },
      "/todos/{id}": {
        title: "Todo",
        children: [
          notepad,
          link("Files", address("/todos/{id}", { id: boundTo("params", "id") }, { section: { value: "files" } })),
          link("Next", address("/todos/9")),
          link("Done", address("/done")),
        ],
      },
      "/done": { title: "Done", children: [{ type: "text", text: "The done page" }] },
    },
  });

const question = () => document.querySelector('[data-surface="confirmation"]');
const answer = (part: "submit" | "cancel") => rendered!.click(question()!.querySelector(`[data-telo-part="${part}"]`)!);
const follow = (text: string) => rendered!.click(rendered!.parts("link").find((each) => each.textContent === text) as HTMLElement);
const note = () => rendered!.fixture("note") as HTMLInputElement;

describe("a component holding unsaved input", () => {
  it.each([
    ["another page", "Done", "/done"],
    ["another value of the page's path variable", "Next", "/todos/9"],
  ])("asks before the application moves to %s, and moves once the input is dropped", async (_name, text, path) => {
    rendered = await show("/todos/7");
    await rendered.enter(note(), "Half written");
    await follow(text);
    expect(window.location.pathname).toBe("/todos/7");
    await answer("cancel");
    expect([window.location.pathname, note().value]).toEqual(["/todos/7", "Half written"]);
    await follow(text);
    await answer("submit");
    expect(window.location.pathname).toBe(path);
  });

  it("is kept with nothing asked by a move changing the page's query alone, which it is drawn again with", async () => {
    rendered = await show("/todos/7");
    await rendered.enter(note(), "Half written");
    await follow("Files");
    expect([question(), rendered.fixture("notepad").getAttribute("data-query"), note().value]).toEqual([null, "?section=files", "Half written"]);
  });

  it("asks nothing once it ended its hold", async () => {
    rendered = await show("/todos/7");
    await rendered.enter(note(), "Written");
    await rendered.click(rendered.fixture("save"));
    await follow("Done");
    expect([question(), window.location.pathname]).toEqual([null, "/done"]);
  });

  it.each([
    ["its close button", () => rendered!.click(rendered!.part("surface-close"))],
    ["Escape", () => rendered!.escape()],
    ["a press outside it", () => rendered!.pointerDown(rendered!.part("surface-overlay"))],
  ])("asks before the surface it is in closes by %s", async (_name, close) => {
    rendered = await show("/", drawer);
    await rendered.click(rendered.parts("row-edit")[0]);
    await rendered.enter(note(), "Half written");
    await rendered.focus(note());
    await close();
    await answer("cancel");
    expect(note().value).toBe("Half written");
    await rendered.focus(note());
    await close();
    await answer("submit");
    expect(document.querySelector('[data-fixture="note"]')).toBeNull();
  });

  it("asks before another record opens in its surface", async () => {
    rendered = await show("/", panel);
    await rendered.click(rendered.parts("row-edit")[0]);
    await rendered.enter(note(), "Half written");
    await rendered.click(rendered.parts("row-edit")[1]);
    await answer("cancel");
    expect(note().value).toBe("Half written");
    await rendered.click(rendered.parts("row-edit")[1]);
    await answer("submit");
    expect(note().value).toBe("");
  });

  it("holds nothing back once it is no longer drawn", async () => {
    rendered = await show("/todos/7");
    await rendered.enter(note(), "Half written");
    rendered.setPage("/todos/{id}", { title: "Todo", children: [link("Done", address("/done"))] });
    await rendered.hello();
    await rendered.hello();
    expect(document.querySelector('[data-fixture="note"]')).toBeNull();
    await follow("Done");
    expect([question(), window.location.pathname]).toEqual([null, "/done"]);
  });

  it("holds nothing back by a hold it takes once it is no longer drawn", async () => {
    let hold: () => () => void = () => () => {};
    const Late = () => {
      hold = useHost().holdUnsaved;
      return null;
    };
    rendered = await render({
      path: "/",
      loadModule: async () => ({ Late }),
      pages: { "/": { title: "Late", children: [component("Late"), link("Done", address("/done"))] }, "/done": { title: "Done", children: [link("Back", address("/"))] } },
    });
    await follow("Done");
    // An answer the component waited for arrives after it is gone.
    hold();
    await follow("Back");
    expect([question(), window.location.pathname]).toEqual([null, "/"]);
  });
});

describe("a component of the layout holding unsaved input", () => {
  /** What the layout draws goes on through every move; its button holds and lets go, and it counts the discards. */
  const kept = () =>
    render({
      path: "/",
      loadModule: loadFixtureComponents,
      layouts: { main: { header: [component("NodeCanvas", { nodes: { value: [] } })] } },
      pages: {
        "/": { title: "Start", children: [link("Done", address("/done"))] },
        "/done": { title: "Done", children: [link("Files", address("/done", {}, { section: { value: "files" } })), link("Back", address("/"))] },
      },
    });
  const discards = () => rendered!.fixture("canvas").dataset.discarded;

  it("drops it once as the viewer leaves, never as they stay, and asks nothing more after the move", async () => {
    rendered = await kept();
    await rendered.click(rendered.fixture("hold"));
    await follow("Done");
    await answer("cancel");
    expect([window.location.pathname, discards()]).toEqual(["/", "0"]);
    await follow("Done");
    await answer("submit");
    expect([window.location.pathname, discards()]).toEqual(["/done", "1"]);
    await follow("Files");
    await follow("Back");
    expect([question(), window.location.pathname, discards()]).toEqual([null, "/", "1"]);
  });

  it("asks again for a hold taken since, over the path it is on now", async () => {
    rendered = await kept();
    await follow("Done");
    await rendered.click(rendered.fixture("hold"));
    await follow("Files");
    expect([question(), window.location.search]).toEqual([null, "?section=files"]);
    await follow("Back");
    expect([question() === null, window.location.pathname]).toEqual([false, "/done"]);
  });

  it("drops nothing of a hold it ended while the question was open", async () => {
    rendered = await kept();
    await rendered.click(rendered.fixture("hold"));
    await follow("Done");
    await rendered.click(rendered.fixture("hold"));
    await answer("submit");
    expect([window.location.pathname, discards()]).toEqual(["/done", "0"]);
  });
});
