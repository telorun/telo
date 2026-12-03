import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import {
  DEFAULT_PAGE_WIDTH,
  DEFAULT_SIZE,
  ELEMENT_DEFAULTS,
  fallbackSurface,
  resolved,
  resolvedMember,
  resolvedSize,
  type ApplicationDefaults,
} from "../src/application-defaults.js";
import { dialogSpec, drawerSpec } from "../src/surface-spec.js";

type Schema = Record<string, any>;
type Row = { name: string; chain: "size" | "member"; element: any; member?: string; own: unknown; holder?: unknown; defaults: ApplicationDefaults; result: unknown };

const rows: Row[] = JSON.parse(readFileSync(new URL("../../conformance/defaults.json", import.meta.url), "utf8")).rows;
const docs: Schema[] = parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8"), { logLevel: "silent" }).map((doc) =>
  doc.toJS(),
);
const named = (name: string): Schema => docs.find((doc) => doc.metadata?.name === name)!.schema;
/** `Ui.SpecNode` and the shapes it names, as the registry hands them to a walk. */
const schemas = { root: named("SpecNode"), resolve: (id: string) => (id.startsWith("telo:Ui/") ? named(id.slice("telo:Ui/".length)) : undefined) };
const defaultsShape: Schema = docs.find((doc) => doc.metadata?.name === "Defaults")!.schema;
const entries: Schema = defaultsShape.properties.elements.properties;

describe("the application's defaults", () => {
  it.each(rows)("$name", (row) => {
    const answer =
      row.chain === "size"
        ? resolvedSize(row.own as never, row.holder as never, row.element, row.defaults)
        : resolvedMember(row.element, row.member!, row.own, row.defaults);
    expect(answer).toBe(row.result);
  });

  it("holds the constants to the defaults the Ui.Defaults shape documents", () => {
    const documented: Schema = {};
    for (const [name, entry] of Object.entries(entries)) {
      const found = documentedIn(entry);
      if (Object.keys(found).length > 0) documented[name] = found;
    }
    expect(documented).toEqual(ELEMENT_DEFAULTS);
    expect(defaultsShape.properties.size.default).toBe(DEFAULT_SIZE);
    expect(entries.page.properties.width.default).toBe(DEFAULT_PAGE_WIDTH);
  });

  it("is closed: a member nothing reads is refused", () => {
    expect(defaultsShape.additionalProperties).toBe(false);
    expect(defaultsShape.properties.elements.additionalProperties).toBe(false);
    for (const entry of Object.values(entries)) {
      const body = entry.$ref ? defaultsShape.$defs.Sized : entry;
      expect(body.additionalProperties).toBe(false);
    }
    expect(Object.keys(entries)).not.toContain("components");
    expect(Object.keys(defaultsShape.properties)).toEqual(["size", "elements"]);
  });
});

const kindSchema = (name: string): Schema => docs.find((doc) => doc.metadata?.name === name)!.schema;
const resolveRef = (property: Schema): Schema => (property.$ref ? kindSchema(String(property.$ref).split("/").pop()!) : property);
const stripped = (property: Schema): Schema => {
  const { default: _default, title, description, ...shape } = resolveRef(property);
  return shape;
};

/** Every `default:` of an entry, at its key path. */
function documentedIn(entry: Schema): Schema {
  const found: Schema = {};
  for (const [name, property] of Object.entries((entry.properties ?? {}) as Record<string, Schema>)) {
    if ("default" in property) found[name] = property.default;
    else if (property.properties) {
      const nested = documentedIn(property);
      if (Object.keys(nested).length > 0) found[name] = nested;
    }
  }
  return found;
}

describe("a document with members left null", () => {
  const dismiss = { escape: true, outside: true, closeButton: true };
  const node = (extra: Schema) => ({ fill: false, ...extra });
  const fillIn = (value: unknown, defaults: ApplicationDefaults, shape?: string) => resolved(value, defaults, schemas, shape);

  it("fills each sized element along its chain, a holder's parts following the holder", () => {
    const defaults: ApplicationDefaults = { size: "lg", elements: { badge: { size: "xs" }, button: { size: "sm" }, chat: { size: "xl" } } };
    const out = fillIn(
      [
        node({ type: "badge", text: "x", size: null }),
        node({ type: "menu", items: [], size: null }),
        node({ type: "badge", text: "y", size: "md" }),
        node({ type: "chat", size: null, buttons: { copy: { type: "text", size: null }, edit: { type: "text", size: "xs" } } }),
        node({ type: "form", size: null, schema: { size: null } }),
      ],
      defaults,
    ) as Schema[];
    expect(out.map((entry) => entry.size)).toEqual(["xs", "lg", "md", "xl", "lg"]);
    expect(out[3].buttons).toEqual({ copy: { type: "text", size: "xl" }, edit: { type: "text", size: "xs" } });
    expect(out[4].schema).toEqual({ size: null });
  });

  it("enters the nodes a node holds", () => {
    const out = fillIn(node({ type: "stack", press: null, children: [node({ type: "badge", text: "x", size: null })] }), { size: "lg" }) as Schema;
    expect(out.children[0].size).toBe("lg");
  });

  it("fills a surface's, an aside's and a listing's members", () => {
    const defaults: ApplicationDefaults = {
      elements: { dialog: { size: "lg" }, aside: { side: "end" }, listing: { show: { count: false } }, drawer: { size: "sm" } },
    };
    const dialog = fillIn({ type: "dialog", size: null, modal: true, dismiss }, defaults) as Schema;
    expect(dialog.size).toBe("lg");
    const aside = fillIn(
      { side: null, size: null, frame: null, toggle: { type: "icon", icon: null, label: "hidden", size: null }, label: {}, collapse: null, compact: null, actions: [] },
      defaults,
      "/$defs/Aside",
    ) as Schema;
    expect([aside.side, aside.size, aside.frame, aside.toggle.size]).toEqual(["end", "md", "flush", "md"]);
    expect(aside.compact).toEqual(drawerSpec({ side: "end", size: "sm" }));
    const listing = fillIn(node({ type: "listing", size: null, rowActionsDisplay: null, show: { count: null } }), defaults) as Schema;
    expect([listing.rowActionsDisplay, listing.show.count, listing.size]).toEqual(["auto", false, "md"]);
  });

  it("leaves a document with nothing null equal", () => {
    const document = [node({ type: "badge", text: "x", size: "md" }), { ...dialogSpec(), size: "md" }];
    expect(fillIn(document, {})).toEqual(document);
  });

  it("never enters author data: a component's props and a binding's literal pass through unchanged", () => {
    const literal = { type: "badge", text: "hi", fill: false };
    const component = node({
      type: "component",
      module: { digest: "a", path: "b" },
      export: "Widget",
      external: [],
      stylesheets: [],
      props: { widget: { value: literal }, popup: { value: { type: "dialog", dismiss: {}, size: null } }, rows: { value: { type: "list", reads: {}, fill: true } } },
    });
    const value = node({ type: "value", value: { value: { type: "list", reads: {}, fill: true, size: null } }, labels: [] });
    const document = [component, value];
    const out = fillIn(document, { size: "lg" });
    expect(JSON.stringify(out)).toBe(JSON.stringify(document));
  });

  it("leaves a bound text as it is, for translation to read", () => {
    const record = { text: { plural: "n", cases: { one: "{$n} item", other: "{$n} items" } }, context: null, lang: "en", computed: false };
    const document = node({ type: "text", text: { text: record, values: { n: { value: 3 } } } });
    expect(fillIn(document, {})).toEqual(document);
  });

  it("is the one source of the dialog an opened page falls back on", () => {
    expect(fallbackSurface({ elements: { dialog: { size: "full" } } })).toEqual({ ...dialogSpec(), size: "full" });
    expect(fallbackSurface(undefined)).toEqual({ ...dialogSpec(), size: "md" });
  });
});

describe("an entry of the defaults shape", () => {
  // Each member names the same-named member of the element it reaches, so the two cannot drift apart.
  const reached: Record<string, [string, string][]> = {
    listing: [["Listing", "rowActionsDisplay"], ["Listing", "size"]],
    list: [["Node", "rowActionsDisplay"]],
    listLayout: [["ListLayout", "frame"]],
    cardLayout: [["CardLayout", "size"]],
    dialog: [["Dialog", "size"]],
    drawer: [["Drawer", "side"], ["Drawer", "size"]],
    panel: [["Panel", "side"], ["Panel", "size"]],
    popover: [["Popover", "side"], ["Popover", "align"]],
    aside: [["Aside", "side"], ["Aside", "size"], ["Aside", "frame"]],
    page: [["Page", "width"]],
  };
  it("takes the shape of the member it names, apart from its default", () => {
    for (const [entry, members] of Object.entries(reached)) {
      for (const [kind, member] of members) {
        const own = entries[entry].properties[member.split(".")[0]];
        const target = kindSchema(kind).properties?.[member];
        if (!target) continue;
        expect(stripped(own), `${entry}.${member}`).toEqual(stripped(target));
      }
    }
  });

  it("types a control step as Ui.Size everywhere it is written", () => {
    for (const kind of ["Listing", "Form", "Prompt", "Filters", "Chat", "NavigationPane", "ButtonDisplay"]) {
      expect(kindSchema(kind).properties?.size?.$ref, kind).toBe("telo://Self/Size");
    }
  });
});
