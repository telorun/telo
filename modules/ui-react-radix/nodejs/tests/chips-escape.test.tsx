// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { mount } from "../../../ui-react/nodejs/src/browser/app.js";
import { runScene, type Scene } from "../../../ui-react/nodejs/src/contract/interpreter.js";
import data from "../../../ui-react/nodejs/src/contract/scenes.json" with { type: "json" };
import * as radix from "../src/controls/index.js";

const text = (message: string) => ({ message: [message], lang: "en" });
const drawer = { type: "drawer", side: "end", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } };
const page = (children: unknown[]) => ({ specVersion: 2, title: text("Team"), lang: "en", query: {}, width: "contained", children });
const options = {
  type: "endpoint",
  schema: { type: "object", properties: { id: { type: "string" } } },
  value: { root: "row", path: ["id"] },
  label: { expression: "row.id", chain: { root: "row", path: ["id"] } },
  query: {},
  url: { path: { value: "/api/people" }, pathParams: {}, queryParams: {} },
  pageSize: 25,
};
const schema = { type: "object", properties: { team: { type: "array", items: { type: "string" } } } };
const form = {
  type: "form",
  id: "team",
  schema,
  record: { basePath: "/api/teams", key: null, answer: schema },
  initialValues: null,
  unsaved: "confirm",
  afterSubmit: "close",
  fields: [{ type: "choice", property: "team", label: text("Team"), control: "auto", options }],
  groups: [],
  state: { address: false, store: { type: "memory" }, fields: [] },
  onSubmit: null,
  autosave: null,
  onSuccess: [],
  onFailure: [],
  clearAnswerOn: [],
};
const surfaces = { part: "surface" };
const scene: Scene = {
  name: "a box of chips listing nothing, in a drawer",
  path: "/",
  app: { specVersion: 2, title: text("Team"), lang: "en", pages: [{ path: "/", layouts: [] }, { path: "/team", layouts: [] }], stylesheets: [], controls: { stylesheets: {}, sets: [] }, compactBelow: "40rem" },
  pages: {
    "/": page([{ type: "link", text: text("Open"), to: { type: "openPage", href: { path: { value: "/team" }, pathParams: {}, queryParams: {} }, surface: drawer, keepsSurface: true } }]),
    "/team": page([form]),
  },
  responses: { "GET /api/people": { status: 200, body: { choices: [], next: null } } },
  steps: [
    { click: { part: "link" } },
    { click: { part: "search-input" } },
    { expect: { present: [{ part: "picker-empty" }] } },
    { key: "Escape" },
    { expect: { present: [surfaces], absent: [{ part: "picker-empty" }] } },
    { key: "Escape" },
    { expect: { absent: [surfaces] } },
  ],
};

describe("a box of chips on Radix, in a drawer", () => {
  it("closes what lists nothing on Escape, leaving the drawer for a second one", async () => {
    const url = "/_telo/ui/assets/radix/controls.js";
    const problems = await runScene({
      window,
      scene,
      texts: data.texts,
      mount: (root, loadModule) => {
        const mounted = mount(root, { loadModule });
        return () => mounted.unmount();
      },
      controls: { stylesheets: {}, sets: [{ module: url, exports: Object.keys(radix) }] },
      load: (asked) => (asked === url ? Promise.resolve(radix as Record<string, unknown>) : undefined),
    });
    expect(problems).toEqual([]);
  });
});
