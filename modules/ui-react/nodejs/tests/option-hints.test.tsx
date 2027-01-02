// @vitest-environment jsdom
import { createElement, type ComponentType } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { mount } from "../src/browser/app.js";
import { BUILT_IN_CONTROLS } from "../src/browser/controls/index.js";
import { runScene, type Scene } from "../src/contract/interpreter.js";
import data from "../src/contract/scenes.json" with { type: "json" };
import { boundTo } from "./delegated-support.js";
import { render, type Rendered } from "./harness.js";
import { address, filtersNode, formNode, listingNode, memoryState } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const row = (name: string) => boundTo("row", name);
const record = { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" }, about: { type: "string" } } };
const people = [
  { id: "ada", name: "Ada", about: "Writes engines" },
  { id: "alan", name: "Alan" },
];
const offered = { value: { root: "row", path: ["id"] }, label: row("name"), hint: row("about"), pageSize: 25 };

/** The name and the description an entry is given, read through the relations it declares. */
const described = (entry: Element) =>
  ["aria-labelledby", "aria-describedby"].map((attribute) => {
    const id = entry.getAttribute(attribute);
    return id === null ? null : document.getElementById(id)!.textContent;
  });
const entries = (part: string) => rendered!.parts(part).map((each) => [...each.querySelectorAll("span")].map((span) => span.textContent));

describe("an option's hint", () => {
  it("stands under the label in a choice field's list and side by side, and never in its trigger", async () => {
    const source = { type: "endpoint", schema: record, ...offered, query: {}, url: address("/api/people") };
    const choice = (property: string, control: string) => ({ type: "choice", property, label: property, description: null, labels: [], control, options: source });
    const schema = { type: "object", properties: { owner: { type: "string" }, reviewer: { type: "string" } } };
    rendered = await render({
      path: "/",
      answers: { "/api/people": () => new Response(JSON.stringify({ choices: people, next: null }), { headers: { "content-type": "application/json" } }) } as never,
      pages: { "/": { title: "Home", children: [formNode("/api/todos", { schema, record: null, state: memoryState([]), fields: [choice("owner", "auto"), choice("reviewer", "options")] })] as never } },
    });
    expect(entries("option")).toEqual([["Ada", "Writes engines"], ["Alan"]]);
    expect(rendered.parts("option").map(described)).toEqual([
      ["Ada", "Writes engines"],
      [null, null],
    ]);
    const select = rendered.part("select");
    await rendered.open(select);
    expect(entries("select-item").slice(1)).toEqual([["Ada", "Writes engines"], ["Alan"]]);
    expect(described(rendered.parts("select-item")[1])).toEqual(["Ada", "Writes engines"]);
    await rendered.escape();
    await rendered.choose(select, "AdaWrites engines");
    expect(select.textContent).toBe("Ada");
  });

  it("stands under the label in a filter's list of several, whose button reads the labels alone", async () => {
    const source = { type: "collection", schema: record, ...offered, basePath: "/api/people", filters: {} };
    const posts = { type: "object", properties: { authorId: { type: "string" } } };
    const listing = listingNode({ schema: posts, basePath: "/api/posts", pageSize: 25, rowStyle: undefined, create: undefined, edit: undefined, delete: false, sort: { sortable: [], initial: null }, columns: [] });
    const field = { property: "authorId", operator: "in", label: "Author", labels: [], schema: posts.properties.authorId, pinned: false, control: "auto", values: "all", options: source };
    const bar = filtersNode(listing as never, { basePath: "/api/posts", fields: [field], state: { address: false, store: { type: "memory" }, fields: ["authorId"] } });
    rendered = await render({ path: "/", collections: { "/api/posts": [], "/api/people": people }, pages: { "/": { title: "Home", children: [bar] as never } } });
    const select = rendered.part("filter-select");
    await rendered.open(select);
    expect(entries("select-item")).toEqual([["Ada", "Writes engines"], ["Alan"]]);
    await rendered.escape();
    await rendered.choose(select, "AdaWrites engines");
    expect(select.textContent).toBe("Ada");
  });
});

describe("a control set built before options carried hints", () => {
  it("passes every scene whose options carry a hint", async () => {
    // The built-in controls that drew no `option-hint` then, handed none of the hints; a Listbox always did.
    const unhinted = (value: unknown): any =>
      Array.isArray(value) ? value.map(unhinted) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "hint").map(([key, each]) => [key, unhinted(each)])) : value;
    const names = ["Select", "MultiSelect", "Combobox", "OptionGroup"] as const;
    const set = Object.fromEntries(
      names.map((name) => {
        const Control = BUILT_IN_CONTROLS[name] as ComponentType<any>;
        return [name, (props: any) => createElement(Control, { ...props, ...(props.options ? { options: unhinted(props.options) } : {}), ...(props.groups ? { groups: unhinted(props.groups) } : {}) })];
      }),
    );
    const url = "/_telo/ui/assets/unhinted/controls.js";
    const hinted = (data.scenes as unknown as Scene[]).filter((scene) => JSON.stringify(scene).includes('"hint"'));
    expect(hinted.length).toBeGreaterThan(0);
    for (const scene of hinted) {
      const problems = await runScene({
        window,
        scene,
        texts: data.texts,
        mount: (root, loadModule) => {
          const mounted = mount(root, { loadModule });
          return () => mounted.unmount();
        },
        controls: { stylesheets: {}, sets: [{ module: url, exports: [...names] }] },
        load: (asked) => (asked === url ? Promise.resolve(set) : undefined),
      });
      expect(problems, scene.name).toEqual([]);
    }
  }, 120_000);
});
