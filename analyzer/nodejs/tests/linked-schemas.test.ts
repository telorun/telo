import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { SchemaLinker, schemaReferenceLabel, type SchemaModule } from "../src/linked-schemas.js";
import { resolveSchemaReference } from "../src/schema-reference.js";

type Schema = Record<string, any>;

const declare = (kind: string, name: string, rest: object = {}) =>
  ({ kind, metadata: { name }, ...rest }) as unknown as ResourceManifest;
const kindDoc = (name: string, schema: object, rest: object = {}) => declare("Telo.Definition", name, { schema, ...rest });
const shape = (name: string, schema: object, rest: object = {}) => declare("Telo.JsonSchema", name, { schema, ...rest });

function moduleOf(
  name: string,
  documents: ResourceManifest[],
  rest: Partial<Omit<SchemaModule, "imports">> & { imports?: Record<string, SchemaModule> } = {},
): SchemaModule {
  return {
    id: `${name}.yaml`,
    name,
    ...rest,
    imports: new Map(Object.entries(rest.imports ?? {})),
    declaration: (wanted) => documents.find((d) => d.metadata.name === wanted),
  };
}

/** The node `ref` names in a linked schema, its own reference followed too. */
function at(linked: Schema, node: Schema): Schema {
  let current = node;
  while (typeof current.$ref === "string") current = resolveSchemaReference(current.$ref, linked, undefined)!.node;
  return current;
}

const dispatch = moduleOf("AcmeDispatch", [
  kindDoc("Outcomes", {
    $defs: {
      Catches: { type: "array", items: { type: "object", properties: { status: { type: "integer" } } } },
      Failure: { $ref: "telo://Self/Failure" },
    },
  }),
  shape("Failure", { type: "object", properties: { reason: { $ref: "#/$defs/Reason" } }, $defs: { Reason: { enum: ["a"] } } }),
  shape("Tree", { type: "object", properties: { children: { type: "array", items: { $ref: "#" } } } }),
]);

describe("linking a kind's schema", () => {
  const server = moduleOf("AcmeServer", [shape("Limit", { type: "integer" })], { imports: { Dispatch: dispatch } });
  const linker = new SchemaLinker();

  it("links a schema-from anchored at a kind, what stands beside it kept", () => {
    const linked = linker.link(
      { properties: { catches: { title: "Mine", "x-telo-schema-from": "Dispatch.Outcomes/$defs/Catches" } } },
      server,
    );
    expect(linked.properties.catches.title).toBe("Mine");
    expect(at(linked, linked.properties.catches).items.properties).toEqual({ status: { type: "integer" } });
  });

  it("resolves each reference in the module whose schema holds it", () => {
    const linked = linker.link(
      { properties: { failure: { "x-telo-schema-from": "Dispatch.Outcomes/$defs/Failure" }, limit: { $ref: "telo://Self/Limit" } } },
      server,
    );
    const failure = at(linked, linked.properties.failure);
    expect(at(linked, failure.properties.reason)).toEqual({ enum: ["a"] });
    expect(at(linked, linked.properties.limit)).toEqual({ type: "integer" });
  });

  it("follows a pointer into a shape, and a canonical id", () => {
    const linked = linker.link(
      {
        properties: {
          pointed: { $ref: "telo://Dispatch/Failure#/properties/reason" },
          canonical: { $ref: "telo:AcmeDispatch/Tree" },
        },
      },
      server,
    );
    expect(at(linked, linked.properties.pointed)).toEqual({ enum: ["a"] });
    expect(at(linked, linked.properties.canonical).type).toBe("object");
  });

  it("keeps a recursive shape one entry reaching itself", () => {
    const linked = linker.link({ properties: { tree: { $ref: "telo://Dispatch/Tree" } } }, server);
    const tree = at(linked, linked.properties.tree);
    expect(at(linked, tree.properties.children.items)).toBe(tree);
  });

  it("links a shape an import re-exports to the module declaring it, through every hop", () => {
    const re = moduleOf("AcmeRe", [], { imports: { Dispatch: dispatch }, exportedResources: ["Dispatch.Tree"] });
    const re2 = moduleOf("AcmeRe2", [], { imports: { Re: re }, exportedResources: ["Re.Tree"] });
    const app = moduleOf("AcmeApp", [], { imports: { Re2: re2 } });
    const linked = linker.link({ properties: { tree: { $ref: "telo://Re2/Tree#/properties/children" } } }, app);
    expect(at(linked, linked.properties.tree).type).toBe("array");
  });

  it("leaves a reference to nothing loaded as written", () => {
    const schema = {
      properties: {
        alias: { $ref: "telo://Absent/Shape" },
        name: { $ref: "telo://Dispatch/Absent" },
        from: { "x-telo-schema-from": "Absent.Kind/$defs/X" },
      },
    };
    expect(linker.link(schema, server)).toBe(schema);
  });

  it("names a linked reference by what it names", () => {
    const linked = linker.link({ properties: { p: { $ref: "telo://Dispatch/Failure#/properties/absent" } } }, server);
    expect(schemaReferenceLabel(linked.properties.p.$ref)).toBe("AcmeDispatch.Failure/properties/absent");
  });

  it("leaves annotations and data alone", () => {
    const ref = { $ref: "telo://Dispatch/Failure" };
    const schema = { properties: { a: { "x-telo-context": ref, default: ref, properties: { default: { type: "string" } } } } };
    expect(linker.link(schema, server)).toBe(schema);
  });
});

it("folds the parents of what it links, each in the module that wrote it", () => {
  const base = moduleOf("AcmeBase", [
    kindDoc("Root", { properties: { root: { $ref: "telo://Self/Part" } } }),
    shape("Part", { type: "boolean" }),
  ]);
  const middle = moduleOf(
    "AcmeMiddle",
    [
      kindDoc("Child", { properties: { own: { type: "string" } } }, { extends: "Base.Root" }),
      kindDoc("Loop", { properties: { own: { type: "string" } } }, { extends: "Self.Loop" }),
      shape("Wide", { properties: { width: { type: "integer" } } }, { extends: "Narrow" }),
      shape("Narrow", { properties: { depth: { type: "integer" } } }),
    ],
    { imports: { Base: base } },
  );
  const app = moduleOf("App", [], { imports: { Middle: middle } });
  const linked = new SchemaLinker().link(
    { properties: { child: { $ref: "telo://Middle/Child" }, loop: { $ref: "telo://Middle/Loop" }, wide: { $ref: "telo://Middle/Wide" } } },
    app,
  );
  const child = at(linked, linked.properties.child);
  expect(Object.keys(child.properties).sort()).toEqual(["own", "root"]);
  expect(at(linked, child.properties.root)).toEqual({ type: "boolean" });
  expect(Object.keys(at(linked, linked.properties.loop).properties)).toEqual(["own"]);
  expect(Object.keys(at(linked, linked.properties.wide).properties).sort()).toEqual(["depth", "width"]);
});

it("follows a re-exported kind to its owner, and no kind a library does not export", () => {
  const owner = moduleOf("AcmeOwner", [kindDoc("Carrier", { $defs: { P: { type: "string" } } })]);
  const facade = moduleOf("AcmeFacade", [kindDoc("Hidden", { $defs: { P: { type: "string" } } })], {
    imports: { Owner: owner },
    exportedKinds: ["Owner.Carrier"],
  });
  const app = moduleOf("App", [], { imports: { Facade: facade } });
  const linked = new SchemaLinker().link(
    { properties: { a: { "x-telo-schema-from": "Facade.Carrier/$defs/P" }, b: { "x-telo-schema-from": "Facade.Hidden/$defs/P" } } },
    app,
  );
  expect(at(linked, linked.properties.a)).toEqual({ type: "string" });
  expect(linked.properties.b.$ref).toBeUndefined();
});

it("tells two loaded versions of one module apart", () => {
  const version = (id: string, type: string) => ({ ...moduleOf("AcmeLib", [shape("S", { type })]), id });
  const app = moduleOf("App", [], { imports: { Old: version("lib@1", "string"), New: version("lib@2", "integer") } });
  const linked = new SchemaLinker().link(
    { properties: { old: { $ref: "telo://Old/S" }, new: { $ref: "telo://New/S" } } },
    app,
  );
  expect(at(linked, linked.properties.old)).toEqual({ type: "string" });
  expect(at(linked, linked.properties.new)).toEqual({ type: "integer" });
});

it("follows a `!ref` written inside a named shape", () => {
  const lib = moduleOf("AcmeLib", [
    shape("Whole", { anyOf: [makeTaggedSentinel("ref", "Part"), { type: "null" }] }),
    shape("Part", { type: "string" }),
  ]);
  const app = moduleOf("App", [], { imports: { Lib: lib } });
  const linked = new SchemaLinker().link({ properties: { whole: { $ref: "telo://Lib/Whole" } } }, app);
  const branches = at(linked, linked.properties.whole).anyOf as Schema[];
  expect(branches.map((branch) => at(linked, branch).type)).toEqual(["string", "null"]);
});

describe("a schema-from naming a sibling reference", () => {
  const engines = moduleOf("AcmeEngines", [
    kindDoc("Engine", { $defs: { Intent: { type: "object", properties: { seed: { type: "integer" } } } } }),
    declare("Self.Engine", "shared"),
  ]);
  const module = moduleOf(
    "App",
    [
      declare("Engines.Engine", "fast"),
      declare("Engines.Engine", "typed", { $defs: { Intent: { type: "object", properties: { own: { type: "string" } } } } }),
    ],
    { imports: { Engines: engines } },
  );
  const linker = new SchemaLinker();
  const derive = (holder: Schema, expression = "engine/$defs/Intent", resource?: Schema) => {
    const found = linker.schemaFrom(expression, { holder, resource }, module);
    return found?.state === "found"
      ? Object.keys(resolveSchemaReference(found.ref, found.document, undefined)!.node.properties)
      : found;
  };

  it("derives from the kind of what is named, declared here, inline or imported", () => {
    expect(derive({ engine: makeTaggedSentinel("ref", "fast") })).toEqual(["seed"]);
    expect(derive({ engine: { kind: "Engines.Engine" } })).toEqual(["seed"]);
    expect(derive({ engine: makeTaggedSentinel("ref", "Engines.shared") })).toEqual(["seed"]);
  });

  it("prefers what the named resource itself declares", () => {
    expect(derive({ engine: makeTaggedSentinel("ref", "typed") })).toEqual(["own"]);
  });

  it("reads an absolute anchor from the resource", () => {
    expect(derive({}, "/engine/$defs/Intent", { engine: { kind: "Engines.Engine", name: "fast" } })).toEqual(["seed"]);
  });

  it("tells an unset sibling from one naming nothing", () => {
    expect(derive({})).toEqual({ state: "unset", field: "engine" });
    expect(derive({ engine: { kind: "Engines.Absent" } })).toEqual({ state: "missing" });
    expect(derive({ engine: { kind: "Engines.Engine" } }, "engine/$defs/Absent")).toEqual({ state: "missing" });
  });

  it("is no business of an expression anchored at a kind", () => {
    expect(derive({}, "Engines.Engine/$defs/Intent")).toBeUndefined();
  });
});

it("names each kind and environment an annotation holds canonically, read in the module that wrote it", () => {
  const base = moduleOf("AcmeBase", [kindDoc("Connection", {})]);
  const store = moduleOf("AcmeStore", [], { imports: { Base: base }, exportedKinds: ["Base.Connection"] });
  const acme = moduleOf(
    "Acme",
    [
      kindDoc("Icon", {}),
      declare("Telo.CelEnvironment", "Renderer"),
      kindDoc("Navbar", { properties: { icon: { "x-telo-ref": { kind: "Self.Icon" } } } }),
      shape("NavigationGroup", {
        $defs: { Icon: { "x-telo-ref": { kind: "Self.Icon" } } },
        properties: {
          icon: { $ref: "#/$defs/Icon" },
          label: { "x-telo-eval": { mode: "delegated", environment: "Self.Renderer" } },
          connection: { "x-telo-ref": "Store.Connection" },
          gone: { "x-telo-ref": "Missing.Thing" },
        },
      }),
    ],
    { imports: { Store: store }, exportedResources: ["Renderer"] },
  );
  const app = moduleOf("App", [], { imports: { Ui: acme } });
  const linked = new SchemaLinker().link(
    {
      properties: {
        icon: { "x-telo-ref": "Ui.Icon" },
        label: { "x-telo-eval": { mode: "delegated", environment: "Ui.Renderer" } },
        navbar: { "x-telo-schema-from": "Ui.Navbar/properties/icon" },
        groups: { $ref: "telo://Ui/NavigationGroup" },
      },
    },
    app,
  );
  expect(linked.properties.icon["x-telo-ref"]).toBe("Acme.Icon");
  expect(linked.properties.label["x-telo-eval"].environment).toBe("Acme.Renderer");
  expect(at(linked, linked.properties.navbar)["x-telo-ref"]).toEqual({ kind: "Acme.Icon" });
  const group = at(linked, linked.properties.groups);
  expect(at(linked, group.properties.icon)["x-telo-ref"]).toEqual({ kind: "Acme.Icon" });
  expect(group.properties.label["x-telo-eval"]).toEqual({ mode: "delegated", environment: "Acme.Renderer" });
  expect(group.properties.connection["x-telo-ref"]).toBe("AcmeBase.Connection");
  expect(group.properties.gone["x-telo-ref"]).toBe("Missing.Thing");
});

describe("a kind's schema naming a structural shape", () => {
  const acme = moduleOf("Acme", [
    kindDoc("Server", {
      type: "object",
      properties: {
        listen: {
          "x-telo-type": { name: "Telo.ListenAddress", protocol: "http" },
          required: ["port"],
          properties: { tls: { type: "object", title: "TLS" } },
        },
        name: { type: "string" },
      },
    }),
  ]);

  it("serves the slot as the object its members compose, beside what the kind wrote", () => {
    const listen = new SchemaLinker().kindSchema("Server", acme)!.properties.listen;
    expect(listen.type).toBe("object");
    expect(listen.required).toEqual(["port"]);
    expect(listen.properties.port).toMatchObject({ type: "integer", minimum: 1, maximum: 65535 });
    expect(listen.properties.address).toMatchObject({ type: "string", default: "0.0.0.0" });
    expect(listen.properties.tls).toMatchObject({ type: "object", title: "TLS" });
    expect(listen["x-telo-type"]).toEqual({ name: "Telo.ListenAddress", protocol: "http" });
  });

  it("leaves a schema naming none as it was written", () => {
    const linker = new SchemaLinker();
    const plain = moduleOf("Acme", [kindDoc("Thing", { type: "object", properties: { name: { type: "string" } } })]);
    expect(linker.kindSchema("Thing", plain)).toEqual({ type: "object", properties: { name: { type: "string" } } });
  });
});
