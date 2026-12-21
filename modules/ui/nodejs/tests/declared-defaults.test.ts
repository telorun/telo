import type { ResourceContext } from "@telorun/sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import * as placements from "../src/filter-placement.js";
import * as navigation from "../src/navigation.js";
import { DateRangeFieldController, InputFieldController } from "../src/field-controllers.js";
import { DateRangePresetsController } from "../src/date-range-presets.js";
import { DateRangeFilterController } from "../src/filter-kind.js";
import * as FiltersController from "../src/filters-controller.js";
import * as CollectionOptionsController from "../src/option-source.js";
import * as surfaces from "../src/surface-controllers.js";
import * as ChatController from "../src/chat-controller.js";
import * as SplitViewController from "../src/split-view-controller.js";
import { asideFrame } from "../src/aside.js";
import { NavbarController, NavigationColumnController } from "../src/navigation-panes.js";
import { IconButtonController } from "../src/button-display.js";
import * as CollectionSourceController from "../src/collection-source.js";
import * as ListingController from "../src/listing-controller.js";
import * as FormController from "../src/form-controller.js";
import * as TableLayoutController from "../src/table-layout.js";
import { BoardLayoutController, CalendarLayoutController, CardLayoutController, ListLayoutController, TimelineLayoutController } from "../src/listing-layouts.js";

type Schema = Record<string, any>;

const docs: Schema[] = parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8"), { logLevel: "silent" }).map(
  (doc) => doc.toJS(),
);
const declared = (name: string): Schema => {
  const found = docs.find((doc) => doc.metadata?.name === name);
  if (!found) throw new Error(`the manifest declares no '${name}'`);
  return found.schema;
};

/** Every `default:` a schema declares, at the member that declares it. */
function defaultsOf(schema: Schema): Schema {
  const defaults: Schema = {};
  for (const [name, property] of Object.entries((schema.properties ?? {}) as Record<string, Schema>)) {
    if ("default" in property) defaults[name] = property.default;
    else if (property.properties && Object.keys(defaultsOf(property)).length > 0) defaults[name] = defaultsOf(property);
  }
  return defaults;
}

const ctx = { resolveRef: (value: unknown) => value, lookupSchema: () => undefined } as unknown as ResourceContext;
const resource = (config: Schema = {}) => ({ kind: "Ui.Fixture", metadata: { name: "fixture" }, ...config }) as never;
const provided = async (controller: { create: (...args: any[]) => Promise<any> }, config?: Schema): Promise<Schema> =>
  (await controller.create(resource(config), ctx)).provide();
/** What a composite answers its holder, which calls it with no arguments. */
const drawn = async (controller: { create: (...args: any[]) => Promise<any> }, config?: Schema): Promise<Schema> =>
  (await controller.create(resource(config), ctx)).invoke({});

const facts = (filters: Schema[] = [], model: Schema = { type: "object", properties: {} }) => ({
  model,
  key: "id",
  query: { filters, sort: [], facets: [] },
  schemas: {},
  relations: {},
});
const endpoint = (basePath: string, collection: Schema = facts()) => ({ basePath, collection: () => collection });
const source = (basePath: string, collection: Schema = facts()) => ({
  reading: () => ({ basePath, collection, relations: {} }),
});
/** A collection as a source reads it: the instance's reading, named so its declaration is found. */
const collectionOf = (name: string, filters: Schema[] = []) => ({
  __ref: true,
  name,
  snapshot: () => ({ model: { schema: { type: "object", properties: {} } }, key: "id", query: { filters, sort: [], facets: [] } }),
});

/** A placement's display members declare no default, so a `compact` placement
 *  can tell an omitted one from a written one and inherit it. */
const displayDefaults = { show: "all", controls: "direct", summary: "none" };

describe("a default the manifest declares", () => {
  const applicationDecided = {
    Dialog: { size: null },
    Drawer: { side: null, size: null },
    Popover: { side: null, align: null },
    InlineSurface: {},
    Panel: { side: null, size: null },
  };
  it.each(Object.keys(applicationDecided) as (keyof typeof applicationDecided)[])("is what %s provides for a member left out", async (kind) => {
    const { type, ...members } = await provided(surfaces[`${kind}Controller`]);
    expect(members).toEqual({ ...defaultsOf(declared(kind)), ...applicationDecided[kind] });
  });

  it.each(["AbovePlacement", "CollapsiblePlacement"] as const)("is what %s provides for a member left out", async (kind) => {
    const { type, ...members } = await provided(placements[`${kind}Controller`]);
    expect(members).toEqual({ ...defaultsOf(declared(kind)), ...displayDefaults });
  });

  it("is what AsidePlacement provides for a member left out, its compact a collapsible placement with its defaults", async () => {
    const { type, compact, ...members } = await provided(placements.AsidePlacementController);
    expect(members).toEqual({ ...defaultsOf(declared("AsidePlacement")), ...displayDefaults });
    expect(compact).toEqual(await provided(placements.CollapsiblePlacementController));
  });

  it("is what a filter bar carries for a policy member, a field member and a state member left out", async () => {
    const bar = (policy?: Schema) =>
      drawn(FiltersController, {
        source: source(
          "/api/todos",
          facts([{ property: "text", operator: "contains" }], { type: "object", properties: { text: { type: "string" } } }),
        ),
        fields: [{ property: "text", operator: "contains", pinned: undefined, control: undefined, values: undefined, default: undefined }],
        content: { type: "text", text: "Todos" },
        policy,
      });
    const policy = defaultsOf(declared("FilterPolicy"));
    // Members holding nothing, as a template forwards absent ones.
    for (const written of [undefined, { placement: undefined, apply: undefined, state: undefined }]) {
      const { node } = await bar(written);
      expect({ apply: node.apply }).toEqual(policy);
      const { type, ...placement } = node.placement;
      expect([type, placement]).toEqual(["above", { ...defaultsOf(declared("AbovePlacement")), ...displayDefaults }]);
      expect(node.state).toEqual({ address: false, store: { type: "memory" }, fields: ["text"] });
      const { pinned, control, values } = node.fields[0];
      expect({ pinned, control, values }).toEqual(defaultsOf(declared("FilterBar").properties.fields.items.anyOf[0]));
    }
    const store = { provide: async () => ({ type: "local" }) };
    const { node } = await bar({ state: { key: "todos", address: undefined, store } });
    expect({ address: node.state.address }).toEqual(defaultsOf(declared("StateRecord")));
  });

  it("is what a field kind answers for a member left out", async () => {
    const answer = async (controller: { create: (...args: any[]) => Promise<any> }, config: Schema, property: Schema) =>
      (await (await controller.create(resource(config), ctx)).invoke({ model: { type: "object", properties: { at: property } } })).spec;
    const input = await answer(InputFieldController, { property: "at", control: undefined }, { type: "string" });
    expect({ control: input.control }).toEqual(defaultsOf(declared("InputField")));
    const range = await answer(
      DateRangeFieldController,
      { property: "at", presets: undefined, default: undefined, weekNumbers: undefined, surface: undefined },
      { type: "object", properties: { from: { type: "string", format: "date" }, to: { type: "string", format: "date" } } },
    );
    expect({ weekNumbers: range.weekNumbers }).toEqual(defaultsOf(declared("DateRangeEntry")));
    expect([range.presets, range.default]).toEqual([null, null]);
    expect(range.surface).toEqual({
      ...(await provided(surfaces.PopoverController)),
      compact: { ...(await provided(surfaces.DrawerController)), side: "bottom" },
    });
  });

  it("is what a date range filter answers for a member left out", async () => {
    const instance = await DateRangeFilterController.create(
      resource({ property: "at", pinned: undefined, presets: undefined, default: undefined, weekNumbers: undefined, surface: undefined }),
      ctx,
    );
    const { spec } = await (instance as unknown as { invoke(inputs: Schema): Promise<Schema> }).invoke({
      model: { type: "object", properties: { at: { type: "string", format: "date-time" } } },
      presetValues: [],
    });
    expect({ pinned: spec.pinned }).toEqual(defaultsOf(declared("Filter")));
    expect({ weekNumbers: spec.weekNumbers }).toEqual(defaultsOf(declared("DateRangeEntry")));
    expect([spec.presets, spec.default]).toEqual([null, null]);
  });

  it("is what date range presets provide for a member left out: every item pinned, in memory", async () => {
    const label = { text: "Today", context: null, lang: "en", computed: false };
    const spec = await provided(DateRangePresetsController, {
      items: [{ name: "today", label, from: { period: "day", offset: undefined }, to: undefined }],
      default: undefined,
      initialPins: undefined,
      weekStart: undefined,
      state: undefined,
    });
    const schema = declared("DateRangePresets");
    expect({ weekStart: spec.weekStart }).toEqual(defaultsOf(schema));
    expect(spec.items).toEqual([{ name: "today", label, from: { period: "day", offset: schema.$defs.Bound.anyOf[1].properties.offset.default }, to: null }]);
    expect([spec.default, spec.initialPins, spec.state]).toEqual([null, ["today"], null]);
  });

  it("is what an option source sends for a page size left out", async () => {
    const spec = await provided(CollectionOptionsController, {
      model: { type: "object", properties: { id: { type: "string" } } },
      value: { root: "row", path: ["id"] },
      label: { root: "row", path: ["id"] },
      endpoint: endpoint("/api/people", facts([{ property: "id", operator: "in" }])),
      pageSize: undefined,
    });
    expect({ pageSize: spec.pageSize }).toEqual(defaultsOf(declared("CollectionOptions")));
  });

  it("is what a source's relation sends for a page size left out", async () => {
    const authors = facts([{ property: "id", operator: "in" }]);
    const declarations: Record<string, Schema> = {
      posts: { metadata: { name: "posts" }, relations: { authorId: { collection: { __ref: true, name: "authors" } } } },
      authors: { metadata: { name: "authors" } },
    };
    const lookup = { ...ctx, resolveDeclaredManifest: (name: string) => declarations[name] } as unknown as ResourceContext;
    const instance = await CollectionSourceController.create(
      resource({
        collection: collectionOf("posts"),
        basePath: "/api/posts",
        relations: { authorId: { endpoint: endpoint("/api/authors", authors), label: { root: "row", path: ["name"] }, pageSize: undefined } },
      }),
      lookup,
    );
    const { relations } = await (instance as unknown as { reading(): Promise<Schema> }).reading();
    expect({ pageSize: relations.authorId.pageSize }).toEqual(defaultsOf(declared("Relation")));
  });

  it("is what a chat carries for a switch and a composer member left out, and an icon button for its label", async () => {
    // The header's roots are typed from named shapes, which this reader holds as open objects.
    const named = new Map<string, Schema>();
    const lookupSchema = (id: string) => named.get(id) ?? named.set(id, { $id: id, type: "object" }).get(id);
    const shapes = { ...ctx, lookupSchema } as unknown as ResourceContext;
    const chat = await ChatController.create(
      resource({ source: { basePath: "/api/chat", spec: async () => ({ operations: [] }) }, show: { copy: undefined }, composer: { actions: undefined } }),
      shapes,
    );
    const { node } = await (chat as unknown as { invoke(inputs: object): Promise<{ node: Schema }> }).invoke({});
    const { show, composer } = defaultsOf(declared("Chat"));
    expect({ show: node.show, composer: node.composer }).toEqual({ show, composer });
    const button = await (await IconButtonController.create(resource({ label: undefined }), ctx)).provide();
    expect({ label: button.label }).toEqual(defaultsOf(declared("IconButton")));
  });

  it("is what an aside carries for a member left out, in a split view as in a layout", async () => {
    const empty = { type: "stack", children: [] };
    const { collapse } = defaultsOf(declared("Aside"));
    const written = { label: "Filters", content: empty, collapse: {} };
    const filled = (await asideFrame(written, ctx, "the owner", "aside")).frame;
    expect({ side: filled.side, size: filled.size, frame: filled.frame, collapse: filled.collapse }).toEqual({
      side: null,
      size: null,
      frame: null,
      collapse: { ...collapse, state: null },
    });
    expect(filled.toggle).toEqual({ type: "icon", icon: null, label: "hidden", size: null });
    expect(filled.compact).toBeNull();
    const { node } = await drawn(SplitViewController, { aside: written, content: empty });
    expect(node.aside).toEqual({ ...filled, actions: [], content: { ...empty, press: null, fill: false } });
  });

  it("is what a listing carries for a member left out", async () => {
    const { node } = await drawn(ListingController, {
      source: source("/api/todos"),
      model: { type: "object", properties: {} },
      pageSize: undefined,
      paging: undefined,
      delete: undefined,
    });
    const { pageSize, paging, delete: remove, sort } = defaultsOf(declared("Listing"));
    expect({ pageSize: node.pageSize, paging: node.paging, delete: node.delete }).toEqual({ pageSize, paging, delete: remove });
    expect({ rowActionsDisplay: node.rowActionsDisplay, show: node.show, size: node.size }).toEqual({ rowActionsDisplay: null, show: { count: null }, size: null });
    expect(node.sort).toEqual({ sortable: [], initial: null });
    expect(sort.choosable).toBe(true);
    expect(sort.by).toEqual({ direction: "ascending" });
  });

  it("is a table layout's with nothing listed, for a listing that names no layout", async () => {
    const model = { type: "object", properties: { id: { type: "string" }, title: { type: "string" } } };
    const listing = (layout?: unknown) => drawn(ListingController, { source: source("/api/todos"), model, layout });
    const table = await TableLayoutController.create(resource({ columns: undefined }), ctx);
    expect(JSON.stringify((await listing()).node)).toBe(JSON.stringify((await listing(table)).node));
  });

  it("is what a layout spec carries for a member left out", async () => {
    const model = {
      type: "object",
      properties: { id: { type: "string" }, status: { enum: ["open", "done"] }, on: { type: "string", format: "date" } },
    };
    const collection = facts(
      [
        { property: "status", operator: "eq" },
        { property: "on", operator: "gte" },
        { property: "on", operator: "lte" },
      ],
      model,
    );
    const spec = async (controller: { create: (...args: any[]) => Promise<any> }, config: Schema) =>
      (await (await controller.create(resource(config), ctx)).invoke({ model, collection, relations: {} })).spec;
    const list = await spec(ListLayoutController, { frame: undefined });
    const cards = await spec(CardLayoutController, { size: undefined });
    const calendar = await spec(CalendarLayoutController, { span: { start: "on", end: undefined }, period: undefined });
    const timeline = await spec(TimelineLayoutController, { span: { start: "on" }, groups: undefined, scale: undefined });
    const board = await spec(BoardLayoutController, { groups: { property: "status", values: undefined } });
    expect({ frame: list.frame, size: cards.size }).toEqual({ frame: null, size: null });
    expect({ period: calendar.period }).toEqual(defaultsOf(declared("CalendarLayout")));
    expect({ scale: timeline.scale }).toEqual(defaultsOf(declared("TimelineLayout")));
    expect({ values: board.reads.groups.values }).toEqual(defaultsOf(declared("Grouping")));
  });

  it("is what a form carries for a member left out: the declared lifecycle, no key and no starting record", async () => {
    const collection = { ...facts(), schemas: { create: { type: "object", properties: {} } } };
    const { node } = await drawn(FormController, {
      model: { type: "object", properties: {} },
      record: { source: source("/api/todos", collection) },
    });
    expect(node.record).toEqual({ basePath: "/api/todos", key: null, answer: collection.model });
    expect(node.initialValues).toBeNull();
    expect([node.unsaved, node.afterSubmit]).toEqual([declared("UnsavedInput").default, declared("AfterSubmit").default]);
  });

  it("is what a listing sends for create, edit and press: each text defaulted, press falling back to edit", async () => {
    const to = { provide: async () => ({ type: "navigate", href: "/new" }) };
    const model = { type: "object", properties: {} };
    const listing = async (config: Schema) =>
      (await drawn(ListingController, { model, source: source("/api/todos"), ...config })).node;
    const both = await listing({ create: { to }, edit: { to } });
    expect(both.create).toEqual({ to: await to.provide(), label: { set: "Ui.Translations", key: "create" } });
    expect(both.edit).toEqual({ to: await to.provide(), label: { set: "Ui.Translations", key: "edit" } });
    expect(both.press).toEqual(both.edit);
    const none = await listing({});
    expect([none.create, none.edit, none.press]).toEqual([null, null, null]);
  });

  it("is what a navigation placement provides for a member left out: an overlay drawer from the start edge, under the header", async () => {
    const overlay = await provided(navigation.OverlayNavigationController);
    const { type, ...drawer } = overlay.surface;
    expect([overlay.type, type]).toEqual(["overlay", "drawer"]);
    expect(drawer).toEqual({ ...defaultsOf(declared("Drawer")), side: "start", size: null });
    expect(await provided(navigation.HeaderNavigationController)).toEqual({ type: "header", compact: overlay });
  });

  it("is what a tab bar provides for a member left out: a drawer from the bottom edge", async () => {
    const { type, surface, ...members } = await provided(navigation.TabBarNavigationController);
    expect(type).toBe("tab-bar");
    expect(members).toEqual(defaultsOf(declared("TabBarNavigation")));
    expect(surface).toEqual({ ...(await provided(surfaces.DrawerController)), side: "bottom" });
  });

  it("is what a navigation bar answers for a member left out: no sides, and a menu bar in the header", async () => {
    const delivering = {
      ...ctx,
      createTypeValidator: () => ({ validate: () => {}, isValid: () => true }),
      expandValue: (value: unknown) => value,
    } as unknown as ResourceContext;
    const bar = await NavbarController.create(resource({ navigation: { items: [] }, start: undefined, end: undefined, placement: undefined }), delivering);
    const { node } = await (bar as unknown as { invoke(inputs: object): Promise<{ node: Schema }> }).invoke({});
    const { start, end } = defaultsOf(declared("Navbar"));
    expect({ start: node.start, end: node.end }).toEqual({ start, end });
    expect(node.placement).toEqual(await provided(navigation.HeaderNavigationController));
    const column = await NavigationColumnController.create(resource({ navigation: { items: [] }, state: undefined }), delivering);
    expect((await (column as unknown as { invoke(inputs: object): Promise<{ node: Schema }> }).invoke({})).node.state).toBeNull();
  });
});
