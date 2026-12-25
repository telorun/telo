import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { AliasResolver } from "../src/alias-resolver.js";
import { buildCallGraph, declarationReferences, resourceId } from "../src/call-graph.js";
import { acceptsInline } from "../src/normalize-inline-resources.js";
import { DefinitionRegistry } from "../src/definition-registry.js";
import { createResolveCtx, resolveThrowsUnion } from "../src/resolve-throws-union.js";
import { possibleUses } from "../src/ref-slot.js";
import { refSlotOfEntry } from "../src/reference-reach.js";
import { type DeclaredReference } from "../src/declared-reach.js";
import { manifestFragmentRef, withSchemaFragments } from "../src/manifest-schemas.js";
import {
  buildModuleGraph,
  contentKey,
  edgeClassOf,
  isAmbientHold,
  isUnwired,
  type ModuleGraphDeps,
} from "../src/module-graph.js";
import { kindDeclarationOf } from "../src/kind-declaration.js";
import { declarableBuiltinKinds } from "../src/builtins.js";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments } from "../src/index.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";
import { resolvedReference } from "../src/resolved-reference.js";
import { celScopeHolderOf } from "../src/validate-observed-state.js";

/** Every use the slots at one declared pattern can take — the registry's rule. */
const usesOf = (entries: DeclaredReference["entries"]) => [
  ...new Set(entries.flatMap((entry) => possibleUses(refSlotOfEntry(entry)))),
];

/** A resource's filled reference sites, as `AnalysisRegistry.moduleGraphDeps`
 *  reads them. */
const refSitesOf = (registry: DefinitionRegistry, resource: ResourceManifest) =>
  registry.referenceSites(resource).flatMap((site) =>
    site.refs.length > 0
      ? [{ path: site.path, fieldPath: site.refs[0]!.fieldPath, value: site.data }]
      : [],
  );

const connectionDef = {
  kind: "Telo.Definition",
  metadata: { name: "Connection", module: "sql" },
  extends: "Telo.Provider",
  schema: { type: "object", properties: { file: { type: "string" } } },
};

const commandDef = {
  kind: "Telo.Definition",
  metadata: { name: "Command", module: "sql" },
  extends: "Telo.Operation",
  schema: {
    type: "object",
    properties: {
      connection: { "x-telo-ref": { kind: "sql.Connection", use: "dependency" } },
    },
  },
};

const apiDef = {
  kind: "Telo.Definition",
  metadata: { name: "Api", module: "http" },
  extends: "Telo.Mount",
  schema: {
    type: "object",
    properties: {
      routes: {
        "x-telo-topology-role": "entries",
        type: "array",
        items: {
          type: "object",
          properties: {
            path: { "x-telo-topology-role": "matcher", type: "string" },
            method: { "x-telo-topology-role": "matcher", type: "string" },
            handler: {
              "x-telo-topology-role": "handler",
              "x-telo-ref": { kind: "telo.Executable", use: "trigger.inbound", inputs: "/inputs" },
            },
            inputs: { type: "object" },
          },
        },
      },
    },
  },
};

const serverDef = {
  kind: "Telo.Definition",
  metadata: { name: "Server", module: "http" },
  extends: "Telo.Service",
  schema: {
    type: "object",
    properties: {
      mounts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            path: { type: "string" },
            mount: { "x-telo-ref": { kind: "telo.Mount", use: "dependency" } },
          },
        },
      },
      notFoundHandler: {
        type: "object",
        properties: {
          invoke: { "x-telo-ref": { kind: "telo.Executable", use: "trigger.inbound" } },
          // A SECOND ref slot under the same top-level property, nested past an
          // array and a map — the shape `x-telo-schema-from` gives the real
          // `Http.Server`, whose `returns:` pulls in an encoder per media type.
          returns: {
            type: "array",
            items: {
              type: "object",
              properties: {
                content: {
                  type: "object",
                  additionalProperties: {
                    type: "object",
                    properties: {
                      encoder: { "x-telo-ref": { kind: "codec.Encoder", use: "call" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

/** The shared step grammar as fragment expansion leaves it: the `x-telo-fragment`
 *  stamp sits on the ITEMS, which is what marks the array as a step body. */
const stepItems = {
  "x-telo-fragment": "Step",
  type: "object",
  properties: {
    name: { type: "string" },
    invoke: { "x-telo-ref": { kind: "telo.Executable", use: "call", inputs: "/inputs" } },
    inputs: { type: "object" },
    then: { "x-telo-topology-role": "branch", type: "array" },
  },
};

const sequenceDef = {
  kind: "Telo.Definition",
  metadata: { name: "Sequence", module: "run" },
  extends: "Telo.Task",
  schema: {
    type: "object",
    properties: {
      steps: { "x-telo-topology-role": "steps", type: "array", items: stepItems },
    },
  },
};

const applicationDef = {
  kind: "Telo.Definition",
  metadata: { name: "Application", module: "Telo" },
  extends: "Telo.Template",
  schema: {
    type: "object",
    properties: {
      targets: {
        type: "array",
        items: { "x-telo-ref": { kind: ["Telo.Task", "Telo.Service"], use: "call" } },
      },
    },
  },
};

const DEFS = [connectionDef, commandDef, apiDef, serverDef, sequenceDef, applicationDef];

function ref(name: string, kind: string): Record<string, unknown> {
  return { ...resolvedReference(kind, name) };
}

/** A node by the name it was declared under. A resource name is module-scoped,
 *  so a node's id carries its module when the loader stamped one — a test that
 *  spelled the id by hand would be asserting the id scheme rather than the
 *  behaviour under test. */
function named(graph: ReturnType<typeof fixture>, name: string) {
  return graph.nodes.find((n) => n.name === name)!;
}

/** Registry + deps over a fixed definition set — the projection takes a
 *  structural contract, so a test needs no AnalysisRegistry. */
function fixture(manifests: ResourceManifest[], root?: ResourceManifest) {
  return fixtureWith([], manifests, root);
}

/** As `fixture`, with extra kind definitions for the case under test. */
function fixtureWith(
  extraDefs: unknown[],
  manifests: ResourceManifest[],
  root?: ResourceManifest,
) {
  const defs = [...DEFS, ...(extraDefs as typeof DEFS)];
  const registry = new DefinitionRegistry();
  for (const def of defs) registry.register(def as never);

  const byKind = new Map(
    defs.map((d) => [`${(d.metadata as { module: string }).module}.${d.metadata.name}`, d]),
  );
  const deps: ModuleGraphDeps = {
    // Module-scoped, as `AnalysisRegistry.resolveDefinitionIn` is: a kind is
    // written in its DECLARING module's alias scope, and `Self` there means that
    // module. Resolving canonically alone is what a flattened application does
    // to a library's own `kind: Self.<Kind>` — nothing.
    definition: (kind, module) =>
      (byKind.get(kind) ??
        (module && kind.startsWith("Self.")
          ? byKind.get(`${module}.${kind.slice("Self.".length)}`)
          : undefined)) as never,
    aliasesForModule: (module) => (module === "database" ? ["Database"] : []),
    throwsOf: (resource) => {
      const union = resolveThrowsUnion(resource, throwsCtx);
      return { codes: [...union.codes.keys()], unbounded: union.unbounded };
    },
    refFields: (resource) =>
      (registry.declaredReachOf(resource)?.references ?? []).map(({ path, isArray, kinds, entries }) => ({
        path,
        isArray,
        refs: kinds,
        roles: kinds.map(
          (r) => (byKind.get(r) as { extends?: string } | undefined)?.extends ?? r,
        ),
        uses: usesOf(entries),
        acceptsInline: entries.some((entry) => acceptsInline(resource.kind, entry)),
      })),
    stepTargetsAcceptInline: (resource) => acceptsInline(resource.kind, {}),
    declarationSteps: (declaration) => {
      const { steps, stepPlaces } = declarationReferences(declaration, registry);
      return { steps, places: stepPlaces };
    },
    refSites: (resource) => refSitesOf(registry, resource),
    refPositions: (resource) => registry.referencePositions(resource),
    celScopeHolder: (resource) => celScopeHolderOf(resource, registry, undefined, undefined).holder,
  };

  // The module doc is IN the manifest list, as `flattenForAnalyzer` leaves it:
  // the call graph walks it like any other resource, which is what makes a boot
  // target an ordinary edge. Passing it only as `options.root` made the fixture
  // disagree with the real pipeline about whether those edges exist at all.
  const all = root ? [...manifests, root] : manifests;
  const callGraph = buildCallGraph(all, registry);
  const entryModule = (root?.metadata?.name as string | undefined) ?? "app";
  const throwsCtx = createResolveCtx(all, registry, new AliasResolver(), new Map(), new Set([entryModule]));
  return buildModuleGraph(all, callGraph, deps, {
    ...(root ? { root } : {}),
    entryModule,
  });
}

describe("edge classes", () => {
  it("reduces six uses to three drawing classes", () => {
    expect(edgeClassOf(["call"])).toBe("flow");
    expect(edgeClassOf(["detached"])).toBe("flow");
    expect(edgeClassOf(["trigger.inbound"])).toBe("flow");
    expect(edgeClassOf(["trigger.consumer"])).toBe("flow");
    expect(edgeClassOf(["dependency"])).toBe("holds");
    expect(edgeClassOf(["schema"])).toBe("shape");
  });

  it("reads a slot that both calls and detaches as flow", () => {
    expect(edgeClassOf(["call", "detached"])).toBe("flow");
  });

  it("reads an undeclared use as flow — the conservative direction", () => {
    expect(edgeClassOf([])).toBe("flow");
  });
});

describe("ports", () => {
  it("declares a port for an EMPTY slot", () => {
    const graph = fixture([
      { kind: "http.Server", metadata: { name: "server" }, mounts: [] } as never,
    ]);
    const server = graph.nodeById(resourceId("http.Server", "server"))!;
    const port = server.ports.find((p) => p.slot === "notFoundHandler.invoke");
    expect(port).toBeDefined();
    expect(port!.slots.filter((s) => s.target)).toHaveLength(0);
  });

  it("keeps two slots of one kind apart, with their own classes", () => {
    const graph = fixture([
      {
        kind: "http.Server",
        metadata: { name: "server" },
        mounts: [{ path: "/", mount: ref("api", "http.Api") }],
        notFoundHandler: { invoke: ref("fallback", "run.Sequence") },
      } as never,
      { kind: "http.Api", metadata: { name: "api" }, routes: [] } as never,
      { kind: "run.Sequence", metadata: { name: "fallback" }, steps: [] } as never,
    ]);
    const server = graph.nodeById(resourceId("http.Server", "server"))!;
    expect(server.ports.find((p) => p.slot === "mounts[].mount")!.class).toBe("holds");
    expect(server.ports.find((p) => p.slot === "notFoundHandler.invoke")!.class).toBe("flow");
  });

  it("records the concrete write path of each occupancy plus the append path", () => {
    const graph = fixture([
      {
        kind: "http.Server",
        metadata: { name: "server" },
        mounts: [{ path: "/", mount: ref("api", "http.Api") }],
      } as never,
      { kind: "http.Api", metadata: { name: "api" }, routes: [] } as never,
    ]);
    const port = graph
      .nodeById(resourceId("http.Server", "server"))!
      .ports.find((p) => p.slot === "mounts[].mount")!;
    expect(port.slots[0]).toMatchObject({ path: "mounts[0].mount", target: "api" });
  });

  // A port is a place a value is or could be written. A slot nested past an
  // array or a map has no write site until the item or key exists, so an
  // unwritten one is neither — and drawing it offers a socket that refuses.
  //
  // It is also how `Http.Server` came to render `notFoundHandler` TWICE: rail
  // ports are grouped under their top-level property and drawn one line per
  // port, so the dead `returns[].content.{}.encoder` produced a second,
  // identical, unfillable `notFoundHandler` beside the real one.
  it("declares no port for a slot that is neither occupied nor fillable", () => {
    const graph = fixture([
      {
        kind: "http.Server",
        metadata: { name: "server" },
        mounts: [],
        notFoundHandler: { invoke: ref("fallback", "run.Sequence") },
      } as never,
      { kind: "run.Sequence", metadata: { name: "fallback" }, steps: [] } as never,
    ]);
    const server = graph.nodeById(resourceId("http.Server", "server"))!;

    const underHandler = server.ports.filter((p) => p.slot.startsWith("notFoundHandler"));
    expect(underHandler.map((p) => p.slot)).toEqual(["notFoundHandler.invoke"]);
  });

  it("still declares that port once something occupies it", () => {
    // Dropping it turns on emptiness, never on the shape of the path: a written
    // encoder is a real edge and must keep its port.
    const graph = fixture([
      {
        kind: "http.Server",
        metadata: { name: "server" },
        mounts: [],
        notFoundHandler: {
          returns: [{ content: { "application/json": { encoder: ref("json", "codec.Encoder") } } }],
        },
      } as never,
      { kind: "codec.Encoder", metadata: { name: "json" } } as never,
    ]);
    const server = graph.nodeById(resourceId("http.Server", "server"))!;

    const encoder = server.ports.find((p) => p.slot.endsWith("encoder"));
    expect(encoder).toBeDefined();
    expect(encoder!.slots[0]).toMatchObject({
      path: 'notFoundHandler.returns[0].content.application/json.encoder',
      target: "json",
    });
  });

  // The neighbouring case, and the reason the rule is "neither occupied nor
  // fillable" rather than "nested in an array": one array deep, the append path
  // is determined, so an empty slot is genuinely offerable.
  it("keeps an empty slot that an append path can still reach", () => {
    const graph = fixture([
      { kind: "http.Server", metadata: { name: "server" }, mounts: [] } as never,
    ]);
    const port = graph
      .nodeById(resourceId("http.Server", "server"))!
      .ports.find((p) => p.slot === "mounts[].mount")!;
    expect(port.slots).toHaveLength(0);
    expect(port.addPath).toBe("mounts[0].mount");
  });

  // A region of nodes holds many alternative ref slots per item. Unwritten, none
  // is a place; an app without one drew each of them as a rail line.
  const twoSlotItems = {
    type: "array",
    items: {
      type: "object",
      properties: {
        to: { "x-telo-ref": { kind: "acme.Connection", use: "dependency" } },
        button: { "x-telo-ref": { kind: "acme.Connection", use: "dependency" } },
      },
    },
  };
  const acmeConnectionDef = {
    kind: "Telo.Definition",
    metadata: { name: "Connection", module: "acme" },
    extends: "Telo.Provider",
    schema: { type: "object" },
  };
  const acmeAppDef = {
    kind: "Telo.Definition",
    metadata: { name: "App", module: "acme" },
    extends: "Telo.Service",
    schema: {
      type: "object",
      properties: {
        fallback: twoSlotItems,
        entries: { ...twoSlotItems, "x-telo-topology-role": "entries" },
      },
    },
  };

  it("declares no port for the unwritten ref slots of an array of content items", () => {
    const graph = fixtureWith([acmeConnectionDef, acmeAppDef], [
      { kind: "acme.App", metadata: { name: "app" } } as never,
      { kind: "acme.App", metadata: { name: "written" }, fallback: [{ to: ref("db", "acme.Connection") }] } as never,
      { kind: "acme.Connection", metadata: { name: "db" } } as never,
    ]);
    const fallbackPorts = (name: string) =>
      graph
        .nodeById(resourceId("acme.App", name))!
        .ports.filter((p) => p.slot.startsWith("fallback"))
        .map((p) => [p.slot, p.slots.length]);
    expect(fallbackPorts("app")).toEqual([]);
    expect(fallbackPorts("written")).toEqual([["fallback[].to", 1]]);
  });

  // An entry list is not content: its first entry is written at its add port,
  // so an empty one keeps every slot an entry may fill.
  it("keeps the add ports of an empty entry list whose items hold several ref slots", () => {
    const graph = fixtureWith([acmeConnectionDef, acmeAppDef], [
      { kind: "acme.App", metadata: { name: "app" }, entries: [] } as never,
    ]);
    expect(
      graph
        .nodeById(resourceId("acme.App", "app"))!
        .ports.filter((p) => p.slot.startsWith("entries"))
        .map((p) => [p.slot, p.addPath, p.rowOwned]),
    ).toEqual([
      ["entries[].to", "entries[0].to", true],
      ["entries[].button", "entries[0].button", true],
    ]);
  });

  // A slot that is one value, a list of them or a plain value: only the branch written is a place.
  it("declares only the port of the union branch the written value takes", () => {
    const themeDef = {
      kind: "Telo.Definition",
      metadata: { name: "Theme", module: "acme" },
      extends: "Telo.Service",
      schema: {
        type: "object",
        properties: {
          look: {
            anyOf: [
              { "x-telo-ref": { kind: "acme.Connection", use: "dependency" } },
              {
                type: "array",
                items: {
                  type: "object",
                  properties: { look: { "x-telo-ref": { kind: "acme.Connection", use: "dependency" } } },
                },
              },
            ],
          },
        },
      },
    };
    const graph = fixtureWith([acmeConnectionDef, themeDef], [
      { kind: "acme.Theme", metadata: { name: "one" }, look: ref("db", "acme.Connection") } as never,
      { kind: "acme.Theme", metadata: { name: "many" }, look: [{ look: ref("db", "acme.Connection") }] } as never,
      { kind: "acme.Theme", metadata: { name: "none" } } as never,
      { kind: "acme.Theme", metadata: { name: "plain" }, look: "system" } as never,
      { kind: "acme.Connection", metadata: { name: "db" } } as never,
    ]);
    const lookPorts = (name: string) =>
      graph
        .nodeById(resourceId("acme.Theme", name))!
        .ports.map((p) => [p.slot, p.slots.map((s) => s.path), p.addPath]);
    expect(lookPorts("one")).toEqual([["look", ["look"], undefined]]);
    expect(lookPorts("many")).toEqual([["look[].look", ["look[0].look"], "look[1].look"]]);
    expect(lookPorts("plain")).toEqual([]);
    expect(lookPorts("none")).toEqual([
      ["look", ["look"], undefined],
      ["look[].look", [], "look[0].look"],
    ]);
  });
});

describe("rows", () => {
  it("names a step row after the step, not its index", () => {
    const graph = fixture([
      {
        kind: "run.Sequence",
        metadata: { name: "seq" },
        steps: [{ name: "first", invoke: ref("cmd", "sql.Command") }],
      } as never,
      { kind: "sql.Command", metadata: { name: "cmd" } } as never,
    ]);
    const rows = graph.nodeById(resourceId("run.Sequence", "seq"))!.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toContain("#step:first");
    expect(rows[0].name).toBe("first");
  });

  it("keeps a step's identity when a sibling is inserted above it", () => {
    const before = fixture([
      {
        kind: "run.Sequence",
        metadata: { name: "seq" },
        steps: [{ name: "second", invoke: ref("cmd", "sql.Command") }],
      } as never,
      { kind: "sql.Command", metadata: { name: "cmd" } } as never,
    ]);
    const after = fixture([
      {
        kind: "run.Sequence",
        metadata: { name: "seq" },
        steps: [
          { name: "first", invoke: ref("cmd", "sql.Command") },
          { name: "second", invoke: ref("cmd", "sql.Command") },
        ],
      } as never,
      { kind: "sql.Command", metadata: { name: "cmd" } } as never,
    ]);
    const id = (g: typeof before) =>
      g.nodeById(resourceId("run.Sequence", "seq"))!.rows.find((r) => r.name === "second")!.id;
    expect(id(after)).toBe(id(before));
    // …and the path still points at where it actually is now.
    expect(
      after.nodeById(resourceId("run.Sequence", "seq"))!.rows.find((r) => r.name === "second")!.path,
    ).toBe("steps[1]");
  });

  it("nests a branch step under its parent row, with depth", () => {
    const graph = fixture([
      {
        kind: "run.Sequence",
        metadata: { name: "seq" },
        steps: [
          { name: "outer", then: [{ name: "inner", invoke: ref("cmd", "sql.Command") }] },
        ],
      } as never,
      { kind: "sql.Command", metadata: { name: "cmd" } } as never,
    ]);
    const rows = graph.nodeById(resourceId("run.Sequence", "seq"))!.rows;
    const inner = rows.find((r) => r.name === "inner")!;
    const outer = rows.find((r) => r.name === "outer")!;
    expect(inner.parent).toBe(outer.id);
    expect(inner.depth).toBe(1);
    expect(inner.id.startsWith(outer.id)).toBe(true);
  });

  it("identifies an entry row by what matches, not by position", () => {
    const routes = (extra: boolean) => [
      ...(extra ? [{ path: "/added", method: "GET", handler: ref("seq", "run.Sequence") }] : []),
      { path: "/orders", method: "POST", handler: ref("seq", "run.Sequence") },
    ];
    const build = (extra: boolean) =>
      fixture([
        { kind: "http.Api", metadata: { name: "api" }, routes: routes(extra) } as never,
        { kind: "run.Sequence", metadata: { name: "seq" }, steps: [] } as never,
      ]);
    const orders = (extra: boolean) =>
      build(extra)
        .nodeById(resourceId("http.Api", "api"))!
        .rows.find((r) => (r.match as { path: string }).path === "/orders")!;
    expect(orders(true).id).toBe(orders(false).id);
    expect(orders(true).index).toBe(1);
    expect(orders(true).target).toBe("seq");
  });

  it("makes the root's targets ordered rows", () => {
    const graph = fixture(
      [{ kind: "run.Sequence", metadata: { name: "migrate" }, steps: [] } as never],
      {
        kind: "Telo.Application",
        metadata: { name: "app" },
        targets: [ref("migrate", "run.Sequence")],
      } as never,
    );
    expect(graph.root!.rows).toMatchObject([{ kind: "target", index: 0, target: "migrate" }]);
  });
});

describe("edges", () => {
  it("attributes a step's edge to the resource whose body declares it, naming the row", () => {
    const graph = fixture([
      {
        kind: "run.Sequence",
        metadata: { name: "seq" },
        steps: [{ name: "run", invoke: ref("cmd", "sql.Command") }],
      } as never,
      { kind: "sql.Command", metadata: { name: "cmd" } } as never,
    ]);
    const seqId = resourceId("run.Sequence", "seq");
    const edge = graph.edgesFrom(seqId).find((e) => e.toName === "cmd")!;
    expect(edge.from).toBe(seqId);
    expect(edge.row).toBe(graph.nodeById(seqId)!.rows[0].id);
    expect(edge.class).toBe("flow");
    expect(edge.inputs).toBe("/inputs");
  });

  it("emits boot edges from the root, flagged and ordered", () => {
    const graph = fixture(
      [
        { kind: "run.Sequence", metadata: { name: "migrate" }, steps: [] } as never,
        { kind: "http.Server", metadata: { name: "server" }, mounts: [] } as never,
      ],
      {
        kind: "Telo.Application",
        metadata: { name: "app" },
        targets: [ref("migrate", "run.Sequence"), ref("server", "http.Server")],
      } as never,
    );
    const boot = graph.edgesFrom(graph.root!.id);
    expect(boot.map((e) => e.toName)).toEqual(["migrate", "server"]);
    expect(boot.every((e) => e.boot && e.class === "flow")).toBe(true);
    expect(boot[0].to).toBe(resourceId("run.Sequence", "migrate"));
  });

  it("keeps an edge whose target resolves to nothing", () => {
    const graph = fixture([
      {
        kind: "sql.Command",
        metadata: { name: "cmd" },
        connection: ref("missing", "sql.Connection"),
      } as never,
    ]);
    const edge = graph.edgesFrom(resourceId("sql.Command", "cmd"))[0];
    expect(edge.toName).toBe("missing");
    expect(edge.to).toBeUndefined();
  });

  it("collapses a hold on infrastructure, and only that", () => {
    const graph = fixture([
      {
        kind: "http.Server",
        metadata: { name: "server" },
        mounts: [{ path: "/", mount: ref("api", "http.Api") }],
      } as never,
      { kind: "http.Api", metadata: { name: "api" }, routes: [] } as never,
      {
        kind: "sql.Command",
        metadata: { name: "cmd" },
        connection: ref("db", "sql.Connection"),
      } as never,
      { kind: "sql.Connection", metadata: { name: "db" } } as never,
    ]);
    const mount = graph.edgesFrom(resourceId("http.Server", "server"))[0];
    const connection = graph.edgesFrom(resourceId("sql.Command", "cmd"))[0];
    expect(mount.class).toBe("holds");
    expect(connection.class).toBe("holds");
    // The server→mount spine stays drawn; the connection fan-in collapses.
    expect(isAmbientHold(mount, graph)).toBe(false);
    expect(isAmbientHold(connection, graph)).toBe(true);
  });
});

describe("a declaration written inline at a site", () => {
  const KINDS = `kind: Telo.Application
metadata: { name: Acme }
targets:
  - !ref main
logging:
  sinks: []
---
kind: Telo.Definition
metadata: { name: Job }
extends: Telo.Operation
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Wrap }
extends: Telo.Operation
schema:
  type: object
  properties:
    inner: { x-telo-ref: { kind: Telo.Operation, use: call } }
---
kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Task
schema:
  type: object
  properties:
    handler: { x-telo-ref: { kind: Telo.Operation, use: call } }
---
kind: Telo.Definition
metadata: { name: Fanout }
extends: Telo.Task
schema:
  type: object
  properties:
    handlers: { type: array, items: { x-telo-ref: { kind: Telo.Operation, use: call } } }
---
kind: Acme.Job
metadata: { name: shared }
`;

  /** The manifest as written, through the real pipeline — an inline
   *  declaration reaches the graph unextracted. */
  async function graphOf(text: string) {
    const url = "/acme/telo.yaml";
    const source: ManifestSource = {
      supports: () => true,
      async read(at: string) {
        if (at !== url) throw new Error(`File not found: ${at}`);
        return { text: `${KINDS}${text}`, source: at };
      },
      resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
    };
    const loaded = await new Loader([source]).loadGraph(url, { desugarImports: true });
    const manifests = flattenForAnalyzer(loaded);
    const registry = new AnalysisRegistry();
    new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(loaded) }, registry);
    const root = manifests.find((m) => m.kind === "Telo.Application")!;
    const options = { root, entryModule: "Acme" };
    return registry.analysisOf(manifests).moduleGraph(registry.moduleGraphDeps(manifests, options), options);
  }

  const SEQUENCE = `---
kind: Telo.Sequence
metadata: { name: main }
steps:
  - name: first
    invoke: { kind: Acme.Wrap, inner: !ref shared }
  - name: second
    invoke:
      kind: Telo.Sequence
      steps:
        - name: inner
          invoke:
            kind: Telo.Sequence
            steps:
              - name: deepest
                invoke: { kind: Acme.Job }
`;

  const main = (graph: Awaited<ReturnType<typeof graphOf>>) => graph.nodes.find((n) => n.name === "main")!;
  const ownedBy = (graph: Awaited<ReturnType<typeof graphOf>>, owner: string) =>
    graph.nodes.filter((n) => n.owner === owner);

  it("draws a step's declaration as a node owned by the step's resource and docked on the step", async () => {
    const graph = await graphOf(SEQUENCE);
    const seq = main(graph);
    const [first] = seq.rows;
    const declared = ownedBy(graph, seq.id);
    expect(declared.map((n) => [n.id, n.kind, n.ownership, n.ownerSite])).toEqual([
      [`${first!.id}/invoke`, "Acme.Wrap", "inline", "steps[0].invoke"],
      [`${seq.rows[1]!.id}/invoke`, "Telo.Sequence", "inline", "steps[1].invoke"],
    ]);
    expect(first).toMatchObject({ targetNode: declared[0]!.id, dispatch: { path: "steps[0].invoke", inline: true } });
    expect(seq.rows.map((r) => r.kind)).toEqual(["step", "step"]);
    expect(graph.edgesFrom(declared[0]!.id).map((e) => [e.path, e.to])).toEqual([
      ["inner", graph.nodes.find((n) => n.name === "shared")!.id],
    ]);
  });

  it("draws an inline sequence's own steps, three levels deep", async () => {
    const graph = await graphOf(SEQUENCE);
    const second = ownedBy(graph, main(graph).id)[1]!;
    const inner = ownedBy(graph, second.id);
    const deepest = ownedBy(graph, inner[0]!.id);
    expect(second.rows.map((r) => [r.name, r.path, r.targetNode])).toEqual([["inner", "steps[0]", inner[0]!.id]]);
    expect(inner.map((n) => [n.kind, n.ownerSite])).toEqual([["Telo.Sequence", "steps[0].invoke"]]);
    expect(inner[0]!.rows.map((r) => [r.name, r.targetNode])).toEqual([["deepest", deepest[0]!.id]]);
    expect(deepest.map((n) => [n.kind, n.ownerSite, n.role])).toEqual([
      ["Acme.Job", "steps[0].invoke", "Telo.Operation"],
    ]);
  });

  it("draws a reference inside a declaration at a plain slot as an edge from its node", async () => {
    const graph = await graphOf(`---
kind: Acme.Holder
metadata: { name: holder }
handler: { kind: Acme.Wrap, inner: !ref shared }
`);
    const holder = graph.nodes.find((n) => n.name === "holder")!;
    const shared = graph.nodes.find((n) => n.name === "shared")!;
    const [declared] = ownedBy(graph, holder.id);
    expect(declared).toMatchObject({ id: `${holder.id}#inline:handler`, ownership: "inline", ownerSite: "handler" });
    expect(holder.ports.find((p) => p.slot === "handler")!.slots).toEqual([
      { path: "handler", inline: true, targetNode: declared!.id },
    ]);
    expect(graph.edgesTo(shared.id).map((e) => [e.from, e.path])).toEqual([[declared!.id, "inner"]]);
    expect(isUnwired(shared, graph)).toBe(false);
  });

  it("keeps each declaration's id when two steps swap", async () => {
    const ids = (graph: Awaited<ReturnType<typeof graphOf>>) =>
      graph.nodes.filter((n) => n.ownership === "inline").map((n) => n.id).sort();
    const swapped = SEQUENCE.replace(
      /( {2}- name: first\n.*\n)( {2}- name: second\n(?:.*\n)*)/,
      (_whole, first: string, second: string) => `${second}${first}`,
    );
    expect(swapped).not.toBe(SEQUENCE);
    expect(ids(await graphOf(swapped))).toEqual(ids(await graphOf(SEQUENCE)));
  });

  it("keeps an unnamed declaration's id at an array slot while a field of it is edited", async () => {
    const holderWith = (label: string) => `---
kind: Acme.Fanout
metadata: { name: fan }
handlers:
  - { kind: Acme.Job, label: ${label} }
`;
    const ids = (graph: Awaited<ReturnType<typeof graphOf>>) =>
      graph.nodes.filter((n) => n.ownership === "inline").map((n) => n.id);
    const before = await graphOf(holderWith("one"));
    const fan = before.nodes.find((n) => n.name === "fan")!;
    expect(ids(before)).toEqual([`${fan.id}#inline:handlers[]/0`]);
    expect(ids(await graphOf(holderWith("two")))).toEqual(ids(before));
  });

  it("says where a declaration may be written", async () => {
    const graph = await graphOf(SEQUENCE);
    const root = graph.root!;
    expect(root.ports.find((p) => p.slot === "targets[]")!.acceptsInline).toBe(false);
    expect(root.rows[0]!.dispatch!.acceptsInline).toBe(false);
    expect(root.ports.find((p) => p.slot === "logging.sinks[]")!.acceptsInline).toBe(true);
    expect(main(graph).rows[0]!.dispatch!.acceptsInline).toBe(true);
  });

  it("draws a reference and a read of a name written on one as edges to its node", async () => {
    const graph = await graphOf(`---
kind: Acme.Holder
metadata: { name: holder }
handler: { kind: Acme.Job, metadata: { name: nested } }
---
kind: Acme.Holder
metadata: { name: main }
label: !cel "resources.nested.title"
handler: !ref nested
`);
    const nested = graph.nodes.find((n) => n.name === "nested")!;
    expect(nested.ownership).toBe("inline");
    expect(graph.edgesTo(nested.id).map((e) => [e.from, e.path])).toEqual(
      expect.arrayContaining([[main(graph).id, "handler"], [main(graph).id, "label"]]),
    );
  });

  it("marks a declaration whose kind resolves to nothing rather than dropping it", async () => {
    const graph = await graphOf(`---
kind: Telo.Sequence
metadata: { name: main }
steps:
  - name: x
    invoke: { kind: Acme.Nope }
`);
    expect(ownedBy(graph, main(graph).id)).toMatchObject([{ kind: "Acme.Nope", unknownKind: true }]);
  });
});

describe("where a row's call is written", () => {
  const graph = () =>
    fixture(
      [
        { kind: "sql.Command", metadata: { name: "q" } } as never,
        {
          kind: "http.Api",
          metadata: { name: "api" },
          routes: [
            { path: "/a", method: "GET", handler: { __ref: true, kind: "sql.Command", name: "q" } },
            { path: "/b", method: "GET" },
          ],
        } as never,
        {
          kind: "run.Sequence",
          metadata: { name: "seq" },
          steps: [{ name: "one", invoke: { __ref: true, kind: "sql.Command", name: "q" } }, { name: "two" }],
        } as never,
      ],
      {
        kind: "Telo.Application",
        metadata: { name: "app" },
        targets: [{ __ref: true, kind: "run.Sequence", name: "seq" }],
      } as never,
    );

  const rowsOf = (name: string, kind: string) =>
    graph().nodeById(resourceId(kind, name))!.rows;

  it("marks a dispatch already occupied by a declaration written at the site", () => {
    // Nothing can be wired into one without destroying what is written there,
    // and it is the one thing that can be given a name of its own. A REFERENCE
    // is not one — `{kind, name}` names a resource declared elsewhere.
    const occupied = fixture([
      { kind: "sql.Command", metadata: { name: "q" } } as never,
      {
        kind: "http.Api",
        metadata: { name: "api" },
        routes: [
          { path: "/a", method: "GET", handler: { kind: "sql.Command" } },
          { path: "/b", method: "GET", handler: { __ref: true, kind: "sql.Command", name: "q" } },
        ],
      } as never,
      {
        kind: "run.Sequence",
        metadata: { name: "seq" },
        steps: [
          { name: "declared", invoke: { kind: "sql.Command" } },
          { name: "referenced", invoke: { __ref: true, kind: "sql.Command", name: "q" } },
          { name: "empty" },
        ],
      } as never,
    ]);
    const steps = occupied
      .nodeById(resourceId("run.Sequence", "seq"))!
      .rows.filter((r) => r.kind === "step");
    expect(steps.map((r) => [r.name, r.dispatch?.inline])).toEqual([
      ["declared", true],
      ["referenced", undefined],
      ["empty", undefined],
    ]);
    const routes = occupied
      .nodeById(resourceId("http.Api", "api"))!
      .rows.filter((r) => r.kind === "entry");
    expect(routes.map((r) => r.dispatch?.inline)).toEqual([true, undefined]);
  });

  it("addresses a step's dispatch even when nothing fills it yet", () => {
    // The step item schema sits behind a local `$ref` the field map never
    // descends, so a sequence has no port for `invoke:` — the row is the only
    // thing that can carry the site.
    const rows = rowsOf("seq", "run.Sequence").filter((r) => r.kind === "step");
    expect(rows.map((r) => r.dispatch?.path)).toEqual(["steps[0].invoke", "steps[1].invoke"]);
    expect(rows[0].dispatch?.refs).toEqual(["telo.Executable"]);
  });

  it("addresses an ENTRY's handler on the entry that has none", () => {
    const rows = rowsOf("api", "http.Api");
    expect(rows.map((r) => r.dispatch?.path)).toEqual(["routes[0].handler", "routes[1].handler"]);
  });

  it("makes a boot target its own site", () => {
    const [row] = graph().root!.rows;
    expect(row.dispatch).toEqual({
      path: "targets[0]",
      refs: ["Telo.Task", "Telo.Service"],
      acceptsInline: false,
    });
  });

  it("reports a boot target's invoke: site beside its bare reference", () => {
    // The REAL `Telo.Application`, whose `targets` entry is a union: a bare
    // `!ref` to a Runnable/Service, and an invoke step taking any Executable.
    // Reporting only the first left every Invocable in an application
    // unbootable from an editor — legal in the manifest, offered nowhere.
    const writeLine = {
      kind: "Telo.Definition",
      metadata: { name: "WriteLine", module: "console" },
      extends: "Telo.Operation",
      schema: { type: "object", properties: {} },
    };
    const registry = new DefinitionRegistry();
    registry.register(writeLine as never);
    const root = {
      kind: "Telo.Application",
      metadata: { name: "Report" },
      targets: [{}],
    } as unknown as ResourceManifest;
    const all = [root];
    const callGraph = buildCallGraph(all, registry);
    const throwsCtx = createResolveCtx(
      all,
      registry,
      new AliasResolver(),
      new Map(),
      new Set(["Report"]),
    );
    const built = buildModuleGraph(
      all,
      callGraph,
      {
        definition: (kind) => (kind === "console.WriteLine" ? (writeLine as never) : undefined),
        aliasesForModule: () => [],
        throwsOf: (resource) => {
          const union = resolveThrowsUnion(resource, throwsCtx);
          return { codes: [...union.codes.keys()], unbounded: union.unbounded };
        },
        refFields: (resource) =>
          (registry.declaredReachOf(resource)?.references ?? []).map(({ path, isArray, kinds, entries }) => ({
            path,
            isArray,
            refs: kinds,
            roles: kinds,
            uses: usesOf(entries),
            acceptsInline: entries.some((entry) => acceptsInline(resource.kind, entry)),
          })),
        stepTargetsAcceptInline: (resource) => acceptsInline(resource.kind, {}),
        declarationSteps: (declaration) => {
          const { steps, stepPlaces } = declarationReferences(declaration, registry);
          return { steps, places: stepPlaces };
        },
        refSites: (resource) => refSitesOf(registry, resource),
        refPositions: (resource) => registry.referencePositions(resource),
        celScopeHolder: (resource) => celScopeHolderOf(resource, registry, undefined, undefined).holder,
      },
      { root, entryModule: "Report" },
    );
    const [row] = built.root!.rows;
    expect(row.dispatch?.path).toBe("targets[0]");
    expect(row.dispatch?.refs).toEqual(["Telo.Executable", "Telo.Service"]);
    // `targets[0].ref` accepts exactly what the bare form does, so it is the
    // same site under a second spelling and is not listed again.
    expect(row.dispatch?.alternatives).toEqual([
      { path: "targets[0].invoke", refs: ["Telo.Executable"], acceptsInline: false },
    ]);
  });
});

describe("what a statement IS", () => {
  /** The REAL step grammar, expanded as the loader expands it — the whole point
   *  is that the variant comes from the schema's own branches. */
  const grammarSequence = {
    kind: "Telo.Definition",
    metadata: { name: "Sequence", module: "run" },
    extends: "Telo.Task",
    schema: withSchemaFragments({
      type: "object",
      properties: {
        steps: {
          "x-telo-topology-role": "steps",
          type: "array",
          items: { $ref: manifestFragmentRef("Step") },
        },
      },
    }),
  };

  /** A body with one of every control-flow shape, plus a guarded dispatch. */
  const body = () =>
    fixtureWith(
      [grammarSequence],
      [
        { kind: "sql.Command", metadata: { name: "q" } } as never,
        {
          kind: "run.Sequence",
          metadata: { name: "seq" },
          steps: [
            { name: "plain", invoke: { __ref: true, kind: "sql.Command", name: "q" } },
            { name: "guarded", invoke: { __ref: true, kind: "sql.Command", name: "q" }, when: "inputs.dry" },
            { name: "loop", while: "steps.plain.result != 'x'", do: [] },
            { name: "branch", if: "inputs.ok", then: [] },
            { name: "pick", switch: "inputs.mode", cases: {} },
            { name: "guard", try: [], catch: [] },
            { name: "raise", throw: { code: "ERR_X" } },
            { name: "pure", value: 1 },
            { name: "blank" },
          ],
        } as never,
      ] as never,
      {
        kind: "Telo.Application",
        metadata: { name: "app" },
        targets: [
          { __ref: true, kind: "run.Sequence", name: "seq" },
          { ref: { __ref: true, kind: "run.Sequence", name: "seq" }, when: "variables.migrate" },
        ],
      } as never,
    );

  const steps = () =>
    body()
      .nodeById(resourceId("run.Sequence", "seq"))!
      .rows.filter((r) => r.kind === "step");

  it("labels each step with the grammar branch's own title", () => {
    expect(steps().map((r) => [r.name, r.variantLabel])).toEqual([
      ["plain", "invoke"],
      ["guarded", "invoke"],
      ["loop", "while/do"],
      ["branch", "if/then/else"],
      ["pick", "switch/cases/default"],
      ["guard", "try/catch/finally"],
      ["raise", "throw"],
      ["pure", "value"],
      // A step just added, still empty, matches no branch — and saying nothing
      // is the honest answer, not a guess at what the author meant.
      ["blank", undefined],
    ]);
  });

  it("identifies the branch by its REQUIRED KEYS, which no author can reword", () => {
    // The title is prose. A consumer that branched on it — or sliced a keyword
    // out of it — would break the day someone wrote `title: Loop over items`.
    expect(steps().map((r) => [r.name, r.variant])).toEqual([
      ["plain", "invoke"],
      ["guarded", "invoke"],
      ["loop", "do+while"],
      ["branch", "if+then"],
      ["pick", "cases+switch"],
      ["guard", "try"],
      ["raise", "throw"],
      ["pure", "value"],
      ["blank", undefined],
    ]);
  });

  it("reports a step's branch arrays, an unwritten one empty", () => {
    const byName = Object.fromEntries(
      steps().map((r) => [r.name, r.branches?.map((branch) => ({ path: branch.path, empty: branch.empty }))]),
    );
    expect(byName.branch).toEqual([
      { path: "steps[3].then", empty: true },
      { path: "steps[3].else", empty: true },
    ]);
    expect(byName.loop).toEqual([{ path: "steps[2].do", empty: true }]);
    expect(byName.plain).toBeUndefined();
  });

  it("gives a dispatch only to the steps whose own branch has the slot", () => {
    expect(steps().map((r) => [r.name, r.dispatch?.path])).toEqual([
      ["plain", "steps[0].invoke"],
      ["guarded", "steps[1].invoke"],
      ["loop", undefined],
      ["branch", undefined],
      ["pick", undefined],
      ["guard", undefined],
      ["raise", undefined],
      ["pure", undefined],
      // A step matching no branch yet may still become any of them.
      ["blank", "steps[8].invoke"],
    ]);
  });

  it("carries the expression the statement turns on, whichever keyword spells it", () => {
    expect(steps().map((r) => [r.name, r.predicate])).toEqual([
      ["plain", undefined],
      // A dispatch's `when:` is the same fact a loop's condition is, found
      // through the annotation rather than by knowing the keyword.
      ["guarded", "inputs.dry"],
      ["loop", "steps.plain.result != 'x'"],
      ["branch", "inputs.ok"],
      ["pick", "inputs.mode"],
      ["guard", undefined],
      ["raise", undefined],
      ["pure", undefined],
      ["blank", undefined],
    ]);
  });

  it("carries a boot target's guard, so a conditional one does not read as always", () => {
    expect(body().root!.rows.map((r) => r.predicate)).toEqual([undefined, "variables.migrate"]);
  });
});

describe("nodes", () => {
  it("marks a resource whose kind resolves to nothing rather than dropping it", () => {
    const graph = fixture([
      { kind: "Unknown.Thing", metadata: { name: "mystery" } } as never,
    ]);
    const node = graph.nodeById(resourceId("Unknown.Thing", "mystery"))!;
    expect(node.unknownKind).toBe(true);
    expect(node.role).toBeUndefined();
  });

  it("reads ownership off the declaration, not off a name pattern", () => {
    const graph = fixture([
      {
        kind: "sql.Command",
        metadata: {
          name: "seq_steps_0_invoke",
          xTeloOrigin: { parentKind: "run.Sequence", parentName: "seq", pathFromParent: "steps[0].invoke" },
        },
      } as never,
      { kind: "run.Sequence", metadata: { name: "seq" }, steps: [] } as never,
    ]);
    const inline = graph.nodeById(resourceId("sql.Command", "seq_steps_0_invoke"))!;
    expect(inline.ownership).toBe("inline");
    expect(inline.owner).toBe(resourceId("run.Sequence", "seq"));
    expect(graph.regions).toMatchObject([
      { kind: "inline", owner: resourceId("run.Sequence", "seq"), members: [inline.id] },
    ]);
  });

  it("resolves a kind written in ITS OWN module's alias scope", () => {
    // A library declares its own instances as `kind: Self.<Kind>`, and `Self`
    // means that library. Carried into a flattened application the spelling
    // survives and resolves to nothing there, so every consumer joining on a
    // kind — which slots accept it, which instances a kind has, what schema a
    // form uses — silently missed the whole library.
    const writeLineDef = {
      kind: "Telo.Definition",
      metadata: { name: "WriteLine", module: "console" },
      extends: "Telo.Operation",
      schema: { type: "object", properties: {} },
    };
    const graph = fixtureWith(
      [writeLineDef],
      [
        writeLineDef as never,
        {
          kind: "Self.WriteLine",
          metadata: { name: "writeLine", module: "console", forwardedExport: true },
        } as never,
      ],
    );
    const node = named(graph, "writeLine");
    expect(node.kind).toBe("Self.WriteLine");
    expect(node.canonicalKind).toBe("console.WriteLine");
    expect(node.unknownKind).toBeUndefined();
    // And the kind plane joins on it, so the kind knows its own instances.
    expect(graph.kinds.find((k) => k.id === "console.WriteLine")?.instances).toEqual([node.id]);
  });

  it("leaves a kind already written canonically alone", () => {
    const graph = fixture([{ kind: "sql.Connection", metadata: { name: "db" } } as never]);
    expect(named(graph, "db").canonicalKind).toBeUndefined();
  });

  it("marks an instance declared outside the entry module as external", () => {
    const graph = fixture([
      {
        kind: "sql.Connection",
        metadata: { name: "db", module: "database", forwardedExport: true },
      } as never,
    ]);
    const node = named(graph, "db");
    expect(node.ownership).toBe("imported");
    expect(node.external).toBe(true);
  });
});

describe("content keys", () => {
  it("is stable across key order and distinct across values", () => {
    expect(contentKey({ a: 1, b: 2 })).toBe(contentKey({ b: 2, a: 1 }));
    expect(contentKey({ path: "/a" })).not.toBe(contentKey({ path: "/b" }));
  });
});

describe("regions", () => {
  /** A transaction whose `steps:` slot opens a zone, over the shared grammar. */
  const txDef = {
    kind: "Telo.Definition",
    metadata: { name: "Transaction", module: "sql" },
    extends: "Telo.Operation",
    schema: {
      type: "object",
      properties: {
        steps: {
          "x-telo-topology-role": "steps",
          "x-telo-provides-zone": { atomic: "effects are discarded together" },
          type: "array",
          items: stepItems,
        },
      },
    },
  };

  it("draws a zone as a region over what its body reaches, quoting the author", () => {
    const graph = fixtureWith([txDef], [
      {
        kind: "sql.Transaction",
        metadata: { name: "tx" },
        steps: [{ name: "debit", invoke: ref("cmd", "sql.Command") }],
      } as never,
      { kind: "sql.Command", metadata: { name: "cmd" } } as never,
    ]);
    const zone = graph.regions.find((r) => r.kind === "zone")!;
    expect(zone.owner).toBe(resourceId("sql.Transaction", "tx"));
    expect(zone.site).toBe("steps");
    expect(zone.members).toContain(resourceId("sql.Command", "cmd"));
    expect(zone.attributes).toEqual({ atomic: "effects are discarded together" });
    // The provider is never inside the zone it opens.
    expect(zone.members).not.toContain(zone.owner);
  });

  it("finds a zone that declares no attributes at all", () => {
    const bare = {
      ...txDef,
      metadata: { name: "Bare", module: "sql" },
      schema: {
        type: "object",
        properties: {
          steps: {
            "x-telo-topology-role": "steps",
            "x-telo-provides-zone": true,
            type: "array",
            items: stepItems,
          },
        },
      },
    };
    const graph = fixtureWith([bare], [
      {
        kind: "sql.Bare",
        metadata: { name: "bare" },
        steps: [{ name: "s", invoke: ref("cmd", "sql.Command") }],
      } as never,
      { kind: "sql.Command", metadata: { name: "cmd" } } as never,
    ]);
    expect(graph.regions.filter((r) => r.kind === "zone")).toHaveLength(1);
  });
});

describe("data edges", () => {
  const configDef = {
    kind: "Telo.Definition",
    metadata: { name: "Config", module: "cfg" },
    extends: "Telo.Provider",
    schema: { type: "object", properties: {} },
  };
  const serviceDef = {
    kind: "Telo.Definition",
    metadata: { name: "Listener", module: "net" },
    extends: "Telo.Service",
    schema: {
      type: "object",
      properties: { port: { "x-telo-eval": "compile", type: "integer" } },
    },
  };

  it("draws a CEL read of another resource's state, naming what is read", () => {
    const graph = fixtureWith([configDef, serviceDef], [
      {
        kind: "net.Listener",
        metadata: { name: "listener" },
        port: { __tagged: true, engine: "cel", source: "resources.settings.status.port" },
      } as never,
      { kind: "cfg.Config", metadata: { name: "settings" } } as never,
    ]);
    const edge = graph
      .edgesFrom(resourceId("net.Listener", "listener"))
      .find((e) => e.class === "data")!;
    expect(edge.to).toBe(resourceId("cfg.Config", "settings"));
    expect(edge.read).toBe("resources.settings.status.port");
  });

  it("reads a name inside a string literal as nothing — it parses, never scans", () => {
    const graph = fixtureWith([configDef, serviceDef], [
      {
        kind: "net.Listener",
        metadata: { name: "listener" },
        port: { __tagged: true, engine: "cel", source: "'resources.settings.status.port'" },
      } as never,
      { kind: "cfg.Config", metadata: { name: "settings" } } as never,
    ]);
    expect(graph.edges.filter((e) => e.class === "data")).toHaveLength(0);
  });

  it("states one read once, however many sites make it", () => {
    const graph = fixtureWith([configDef, serviceDef], [
      {
        kind: "net.Listener",
        metadata: { name: "listener" },
        port: { __tagged: true, engine: "interpolate", source: "${{ resources.settings.status.port }}-${{ resources.settings.status.port }}" },
      } as never,
      { kind: "cfg.Config", metadata: { name: "settings" } } as never,
    ]);
    expect(graph.edges.filter((e) => e.class === "data")).toHaveLength(1);
  });
});

describe("the kind plane", () => {
  const webhookDef = {
    kind: "Telo.Definition",
    metadata: { name: "Webhook", module: "notify" },
    extends: "Telo.Operation",
    schema: { type: "object", properties: {} },
    resources: [{ kind: "http.Api", metadata: { name: "post" } }],
    invoke: { kind: "http.Api", name: "post" },
  };
  const slackDef = {
    kind: "Telo.Definition",
    metadata: { name: "Slack", module: "notify" },
    extends: "notify.Webhook",
    schema: { type: "object", properties: {} },
  };
  const modelAbstract = {
    kind: "Telo.Abstract",
    metadata: { name: "Model", module: "ai" },
    extends: "Telo.Provider",
    schema: { type: "object", properties: {} },
  };

  const manifests = [
    webhookDef as never,
    slackDef as never,
    modelAbstract as never,
    { kind: "notify.Slack", metadata: { name: "alerts", module: "notify" } } as never,
  ];
  const root = {
    kind: "Telo.Library",
    metadata: { name: "notify" },
    exports: { kinds: ["Webhook"] },
  } as never;

  function plane() {
    const graph = fixtureWith([webhookDef, slackDef, modelAbstract], manifests, root);
    return { graph, kinds: graph.kinds };
  }

  it("keeps kinds out of the instance plane and in one of their own", () => {
    const { graph, kinds } = plane();
    expect(graph.nodes.filter((n) => !n.root).map((n) => n.name)).toEqual(["alerts"]);
    expect(kinds.filter((k) => !k.builtin).map((k) => k.id).sort()).toEqual(["ai.Model", "notify.Slack", "notify.Webhook"]);
  });

  it("lists every declarable built-in kind, with the module's own instances of it", () => {
    const graph = fixtureWith([], [{ kind: "Telo.Sequence", metadata: { name: "flow" }, steps: [] } as never], root);
    const builtins = graph.kinds.filter((k) => k.builtin);
    expect(builtins.map((k) => k.id).sort()).toEqual(
      declarableBuiltinKinds().map((d) => `Telo.${d.metadata.name}`).sort(),
    );
    expect(builtins.find((k) => k.id === "Telo.Sequence")).toEqual({
      id: "Telo.Sequence",
      name: "Sequence",
      module: "Telo",
      abstract: false,
      role: "Telo.Operation",
      instances: [named(graph, "flow").id],
      template: false,
      own: false,
      builtin: true,
    });
  });

  it("states a kind's role as inherited along `extends`", async () => {
    const text = `kind: Telo.Application
metadata: { name: Acme }
---
kind: Telo.Definition
metadata: { name: Base }
extends: Telo.Task
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Child }
extends: Acme.Base
schema: { type: object }
`;
    const url = "/acme/telo.yaml";
    const source: ManifestSource = {
      supports: () => true,
      async read(at: string) {
        if (at !== url) throw new Error(`File not found: ${at}`);
        return { text, source: at };
      },
      resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
    };
    const loaded = await new Loader([source]).loadGraph(url, { desugarImports: true });
    const manifests = flattenForAnalyzer(loaded);
    const registry = new AnalysisRegistry();
    new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(loaded) }, registry);
    const root = manifests.find((m) => m.kind === "Telo.Application")!;
    const options = { root, entryModule: "Acme" };
    const graph = registry.analysisOf(manifests).moduleGraph(registry.moduleGraphDeps(manifests, options), options);
    expect(graph.kinds.find((k) => k.id === "Acme.Child")?.role).toBe("Telo.Task");
  });

  it("resolves lineage to the kind it specializes", () => {
    const slack = plane().kinds.find((k) => k.id === "notify.Slack")!;
    expect(slack.extendsId).toBe("notify.Webhook");
    expect(slack.extendsName).toBe("notify.Webhook");
  });

  it("marks a kind with a body of its own, and an abstract as non-instantiable", () => {
    const kinds = plane().kinds;
    expect(kinds.find((k) => k.id === "notify.Webhook")!.template).toBe(true);
    expect(kinds.find((k) => k.id === "notify.Slack")!.template).toBe(false);
    expect(kinds.find((k) => k.id === "ai.Model")!.abstract).toBe(true);
  });

  it("joins the two planes: a kind names the instances declared of it", () => {
    const { graph, kinds } = plane();
    const slack = kinds.find((k) => k.id === "notify.Slack")!;
    expect(slack.instances).toEqual([named(graph, "alerts").id]);
  });

  it("reports the export gate for the module's OWN kinds, and claims nothing about a dependency's", () => {
    const kinds = plane().kinds;
    expect(kinds.find((k) => k.id === "notify.Webhook")!.exported).toBe(true);
    expect(kinds.find((k) => k.id === "notify.Slack")!.exported).toBe(false);
    expect(kinds.find((k) => k.id === "ai.Model")!.exported).toBeUndefined();
  });

  // A need type declares a kind its document does not spell out: it is drawn
  // on this plane, through the kind-declaration reader, and never as a box.
  it("draws a need type as a kind, with its fulfilments as its instances", () => {
    const needType = {
      kind: "Telo.NeedType",
      metadata: { name: "Token", module: "notify" },
      fields: { value: { type: "string" } },
    };
    const graph = fixtureWith(
      [kindDeclarationOf(needType)],
      [needType as never, { kind: "notify.Token", metadata: { name: "slackToken", module: "notify" } } as never],
      root,
    );
    expect(graph.nodes.filter((n) => !n.root).map((n) => n.name)).toEqual(["slackToken"]);
    const token = graph.kinds.find((k) => k.id === "notify.Token")!;
    expect(token).toMatchObject({ abstract: false, role: "Telo.Provider", template: false });
    expect(token.instances).toEqual([named(graph, "slackToken").id]);
  });
});

/**
 * A library root lists what it EXPORTS, where an application lists what it
 * boots. `targets:` is forbidden on a `Telo.Library`, so a root that stamps the
 * boot list unconditionally draws a library an affordance for a field it may
 * not have.
 */
describe("the library root's public surface", () => {
  const libraryRoot = (exports: Record<string, unknown>) =>
    ({ kind: "Telo.Library", metadata: { name: "notify" }, exports }) as never;

  const withInstances = (exports: Record<string, unknown>) =>
    fixtureWith(
      [],
      [
        { kind: "sql.Connection", metadata: { name: "db" } } as never,
        { kind: "http.Api", metadata: { name: "routes" }, routes: [] } as never,
      ],
      libraryRoot(exports),
    );

  it("lists exports instead of boot targets, each name list saying what fills it", () => {
    const graph = withInstances({ kinds: ["Webhook"], resources: ["db"] });
    expect(graph.root!.rowArrays).toEqual([
      { field: "exports.kinds", kind: "export", names: "kind", addEntries: [] },
      { field: "exports.resources", kind: "export", names: "resource", addEntries: [] },
      { field: "exports.browser", kind: "export", addEntries: [] },
    ]);
  });

  it("still gives an APPLICATION root its boot list", () => {
    // The two roots differ; neither borrows the other's lists.
    const graph = fixture(
      [],
      { kind: "Telo.Application", metadata: { name: "app" }, targets: [] } as never,
    );
    expect(graph.root!.rowArrays).toEqual([{ field: "targets", kind: "target", addEntries: [] }]);
  });

  it("keeps the two export lists apart, each row named as written", () => {
    const graph = withInstances({ kinds: ["Webhook", "Slack"], resources: ["db"] });
    expect(graph.root!.rows.map((r) => [r.array, r.name, r.path])).toEqual([
      ["exports.kinds", "Webhook", "exports.kinds[0]"],
      ["exports.kinds", "Slack", "exports.kinds[1]"],
      ["exports.resources", "db", "exports.resources[0]"],
    ]);
  });

  it("draws an edge to each exported instance, and none to an exported kind", () => {
    // A kind is a TYPE and lives on the kind plane, which has no box to point
    // at — selecting it there rings its instances instead.
    const graph = withInstances({ kinds: ["Webhook"], resources: ["db", "routes"] });
    const out = graph.edgesFrom(graph.root!.id);
    expect(out.map((e) => e.toName)).toEqual(["db", "routes"]);
    expect(out.map((e) => e.to)).toEqual([
      named(graph, "db").id,
      named(graph, "routes").id,
    ]);
    expect(out.every((e) => e.class === "holds")).toBe(true);
  });

  it("does not report an export as a boot target", () => {
    // Every edge leaving the root used to be flagged `boot` on the premise that
    // the root had no other slots. A library boots nothing.
    const graph = withInstances({ resources: ["db"] });
    expect(graph.edgesFrom(graph.root!.id).some((e) => e.boot)).toBe(false);
  });

  it("docks each export edge on the row that declares it", () => {
    const graph = withInstances({ resources: ["db"] });
    const edge = graph.edgesFrom(graph.root!.id)[0]!;
    const row = graph.root!.rows.find((r) => r.path === "exports.resources[0]")!;
    expect(edge.row).toBe(row.id);
  });

  it("keeps the row of an export that resolves to nothing", () => {
    // A name the library lists but nothing provides is a fact about the
    // manifest; dropping the row would hide the one export that is broken.
    const graph = withInstances({ resources: ["db", "missing"] });
    expect(graph.root!.rows.map((r) => r.name)).toEqual(["db", "missing"]);
    expect(graph.edgesFrom(graph.root!.id).map((e) => e.toName)).toEqual(["db"]);
  });

  it("draws no export rows for a library that declares none", () => {
    const graph = fixtureWith([], [], libraryRoot({}));
    expect(graph.root!.rows).toEqual([]);
    // The arrays are still declared, so the branches are named and empty rather
    // than absent — an ungated library is not the same as one exporting nothing.
    expect(graph.root!.rowArrays.map((a) => a.field)).toEqual([
      "exports.kinds",
      "exports.resources",
      "exports.browser",
    ]);
  });

  it("draws each browser entry as a row named by its specifier, with no edge", () => {
    const graph = withInstances({
      browser: [
        { specifier: "@acme/badges", path: "./browser/badges.js" },
        { path: "./browser/unnamed.js" },
      ],
    });
    const rows = graph.root!.rows;
    expect(rows.map((r) => [r.array, r.name, r.path, r.target])).toEqual([
      ["exports.browser", "@acme/badges", "exports.browser[0]", undefined],
      ["exports.browser", undefined, "exports.browser[1]", undefined],
    ]);
    expect(rows[0]!.id).toBe(`${graph.root!.id}#export:browser/@acme/badges`);
    expect(graph.edgesFrom(graph.root!.id)).toEqual([]);
  });
});

describe("what a row learns from its edge", () => {
  it("carries where the call resolved and where its arguments are written", () => {
    const graph = fixture([
      {
        kind: "run.Sequence",
        metadata: { name: "seq" },
        steps: [{ name: "run", invoke: ref("cmd", "sql.Command"), inputs: { sql: "SELECT 1" } }],
      } as never,
      { kind: "sql.Command", metadata: { name: "cmd" } } as never,
    ]);
    const row = graph.nodeById(resourceId("run.Sequence", "seq"))!.rows[0];
    expect(row.target).toBe("cmd");
    expect(row.targetNode).toBe(resourceId("sql.Command", "cmd"));
    expect(row.inputs).toBe("steps[0].inputs");
  });

  it("gives an entry row the same, from its handler slot", () => {
    const graph = fixture([
      {
        kind: "http.Api",
        metadata: { name: "api" },
        routes: [{ path: "/x", method: "GET", handler: ref("seq", "run.Sequence"), inputs: {} }],
      } as never,
      { kind: "run.Sequence", metadata: { name: "seq" }, steps: [] } as never,
    ]);
    const row = graph.nodeById(resourceId("http.Api", "api"))!.rows[0];
    expect(row.targetNode).toBe(resourceId("run.Sequence", "seq"));
    expect(row.inputs).toBe("routes[0].inputs");
  });
});

describe("unwired", () => {
  it("marks a declaration nothing reaches", () => {
    const graph = fixture([
      { kind: "run.Sequence", metadata: { name: "orphan" }, steps: [] } as never,
    ]);
    const node = graph.nodeById(resourceId("run.Sequence", "orphan"))!;
    expect(isUnwired(node, graph)).toBe(true);
  });

  it("does not mark one that is HELD rather than called", () => {
    const graph = fixture([
      {
        kind: "sql.Command",
        metadata: { name: "cmd" },
        connection: ref("db", "sql.Connection"),
      } as never,
      { kind: "sql.Connection", metadata: { name: "db" } } as never,
    ]);
    expect(isUnwired(graph.nodeById(resourceId("sql.Connection", "db"))!, graph)).toBe(false);
  });

  it("never marks an imported export, which is not the reader's to remove", () => {
    const graph = fixture([
      {
        kind: "run.Sequence",
        metadata: { name: "unused", module: "database", forwardedExport: true },
        steps: [],
      } as never,
    ]);
    const node = named(graph, "unused");
    expect(node.external).toBe(true);
    expect(isUnwired(node, graph)).toBe(false);
  });
});

describe("module-scoped identity", () => {
  /** Two libraries each exporting an `Http.Api` named `routes` — the shape that
   *  collapsed onto one node when identity was `(kind, name)`. */
  const twoRoutes = [
    {
      kind: "http.Api",
      metadata: { name: "routes", module: "Redirect", forwardedExport: true },
      routes: [{ path: "/{code}", method: "GET", handler: ref("resolve", "run.Sequence") }],
    } as never,
    {
      kind: "http.Api",
      metadata: { name: "routes", module: "Admin", forwardedExport: true },
      routes: [{ path: "/links", method: "GET", handler: ref("list", "run.Sequence") }],
    } as never,
  ];

  it("keeps two same-named exports from different libraries apart", () => {
    const graph = fixture(twoRoutes);
    const boxes = graph.nodes.filter((n) => n.name === "routes");
    expect(boxes).toHaveLength(2);
    expect(new Set(boxes.map((b) => b.id)).size).toBe(2);
    // …and each keeps its OWN rows, which is what the collapse was taking.
    expect(boxes.map((b) => b.rows.length)).toEqual([1, 1]);
    expect(boxes.flatMap((b) => b.rows.map((r) => (r.match as { path: string }).path)).sort()).toEqual([
      "/links",
      "/{code}",
    ]);
  });

  it("resolves a bare name in the module that wrote it", () => {
    const graph = fixture([
      {
        kind: "run.Sequence",
        metadata: { name: "caller", module: "A" },
        steps: [{ name: "go", invoke: ref("helper", "sql.Command") }],
      } as never,
      { kind: "sql.Command", metadata: { name: "helper", module: "A" } } as never,
      { kind: "sql.Command", metadata: { name: "helper", module: "B" } } as never,
    ]);
    const edge = graph.edges.find((e) => e.toName === "helper")!;
    expect(graph.nodeById(edge.to!)!.module).toBe("A");
  });
});

describe("the error contract", () => {
  const raisingDef = {
    kind: "Telo.Definition",
    metadata: { name: "Guard", module: "guard" },
    extends: "Telo.Operation",
    throws: { codes: { ERR_DENIED: {} } },
    schema: { type: "object", properties: {} },
  };
  /** A router whose entries carry an error branch under each of the two
   *  annotations that mark one. */
  const routerDef = (marker: Record<string, unknown>) => ({
    kind: "Telo.Definition",
    metadata: { name: "Router", module: "web" },
    extends: "Telo.Mount",
    schema: {
      type: "object",
      properties: {
        routes: {
          "x-telo-topology-role": "entries",
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { "x-telo-topology-role": "matcher", type: "string" },
              handler: {
                "x-telo-topology-role": "handler",
                "x-telo-ref": { kind: "telo.Executable", use: "trigger.inbound" },
              },
              catches: { type: "array", ...marker },
            },
          },
        },
      },
    },
  });

  it("carries what a resource can raise", () => {
    const graph = fixtureWith([raisingDef], [
      { kind: "guard.Guard", metadata: { name: "guard" } } as never,
    ]);
    expect(graph.nodes.find((n) => n.name === "guard")!.throws).toEqual({
      codes: ["ERR_DENIED"],
      unbounded: false,
    });
  });

  for (const [label, marker] of [
    ["the CEL error-context annotation", { "x-telo-error-context": { type: "object" } }],
    ["the dispatch outcome vocabulary", { "x-telo-outcome-list": "catches" }],
  ] as const) {
    it(`marks a row that discharges an error, by ${label}`, () => {
      const graph = fixtureWith([routerDef(marker), raisingDef], [
        {
          kind: "web.Router",
          metadata: { name: "api" },
          routes: [
            { path: "/a", handler: ref("guard", "guard.Guard"), catches: [{ status: 403 }] },
            { path: "/b", handler: ref("guard", "guard.Guard") },
          ],
        } as never,
        { kind: "guard.Guard", metadata: { name: "guard" } } as never,
      ]);
      const rows = graph.nodes.find((n) => n.name === "api")!.rows;
      expect(rows.map((r) => r.catches ?? false)).toEqual([true, false]);
    });
  }
});

describe("what a box offers as a slot", () => {
  it("folds the anyOf sub-shapes of one array into ONE port", () => {
    // A boot target may be written bare, as `{ref, when}`, or as an inline
    // invoke step — three spellings of one position, not three sockets.
    const graph = fixture(
      [{ kind: "run.Sequence", metadata: { name: "migrate" }, steps: [] } as never],
      {
        kind: "Telo.Application",
        metadata: { name: "app" },
        targets: [ref("migrate", "run.Sequence")],
      } as never,
    );
    expect(graph.root!.ports.map((p) => p.slot)).toEqual(["targets[]"]);
  });

  it("does not offer a port for occupancy already drawn as rows", () => {
    const graph = fixture(
      [{ kind: "run.Sequence", metadata: { name: "migrate" }, steps: [] } as never],
      {
        kind: "Telo.Application",
        metadata: { name: "app" },
        targets: [ref("migrate", "run.Sequence")],
      } as never,
    );
    // The row IS the target; a port beside it would be a second control for it.
    expect(graph.root!.ports.find((p) => p.slot === "targets[]")!.rowOwned).toBe(true);
    expect(graph.root!.rows.map((r) => r.target)).toEqual(["migrate"]);
  });
});

describe("what identifies an entry row", () => {
  const nestedMatcherDef = {
    kind: "Telo.Definition",
    metadata: { name: "Router", module: "web" },
    extends: "Telo.Mount",
    schema: {
      type: "object",
      properties: {
        routes: {
          "x-telo-topology-role": "entries",
          type: "array",
          items: {
            type: "object",
            properties: {
              // A matcher whose value is an OBJECT — the shape `Http.Api` uses,
              // where the request schema sits beside the path and method.
              request: { "x-telo-topology-role": "matcher", type: "object" },
              handler: {
                "x-telo-topology-role": "handler",
                "x-telo-ref": { kind: "telo.Executable", use: "trigger.inbound" },
              },
            },
          },
        },
      },
    },
  };

  const routeWith = (schema: unknown) => ({
    kind: "web.Router",
    metadata: { name: "api" },
    routes: [
      {
        request: { path: "/hello", method: "GET", ...(schema ? { schema } : {}) },
        handler: ref("h", "run.Sequence"),
      },
    ],
  });

  it("reads the scalars out of a nested matcher rather than the whole object", () => {
    const graph = fixtureWith([nestedMatcherDef], [
      routeWith(undefined) as never,
      { kind: "run.Sequence", metadata: { name: "h" }, steps: [] } as never,
    ]);
    expect(graph.nodes.find((n) => n.name === "api")!.rows[0].match).toEqual({
      path: "/hello",
      method: "GET",
    });
  });

  it("keeps a row's identity when its request SCHEMA changes", () => {
    const id = (schema: unknown) =>
      fixtureWith([nestedMatcherDef], [
        routeWith(schema) as never,
        { kind: "run.Sequence", metadata: { name: "h" }, steps: [] } as never,
      ]).nodes.find((n) => n.name === "api")!.rows[0].id;
    // Editing a property the row does not show must not detach the selection.
    expect(id({ query: { type: "object" } })).toBe(id(undefined));
  });

  it("carries an expression in a matcher as its tag and source", () => {
    const graph = fixtureWith([nestedMatcherDef], [
      {
        kind: "web.Router",
        metadata: { name: "api" },
        routes: [
          {
            request: { path: { __tagged: true, engine: "cel", source: "variables.base" }, method: "GET" },
            handler: ref("h", "run.Sequence"),
          },
        ],
      } as never,
      { kind: "run.Sequence", metadata: { name: "h" }, steps: [] } as never,
    ]);
    expect(graph.nodes.find((n) => n.name === "api")!.rows[0].match).toEqual({
      path: { tag: "cel", source: "variables.base" },
      method: "GET",
    });
  });

  it("keeps a row's identity when its matcher expression's type changes or cannot be found", async () => {
    // Only the declaration of `variables.base` differs: `string`, `integer`,
    // and none at all, where the expression has no type.
    const appWith = (variable: string) => `kind: Telo.Application
metadata: { name: Web }
targets:
  - !ref server
${variable}---
kind: Telo.Definition
metadata: { name: Server }
extends: Telo.Service
controllers:
  - pkg:telo/local/js?path=./nodejs/web.mjs&local_path=./nodejs/src/index.ts#Server
schema:
  type: object
  properties:
    routes:
      type: array
      x-telo-topology-role: entries
      items:
        type: object
        properties:
          path: { x-telo-topology-role: matcher, x-telo-eval: compile }
          handler:
            x-telo-topology-role: handler
            x-telo-ref: { kind: Telo.Operation, use: trigger.inbound }
---
kind: Telo.Definition
metadata: { name: Task }
extends: Telo.Operation
controllers:
  - pkg:telo/local/js?path=./nodejs/web.mjs&local_path=./nodejs/src/index.ts#Task
schema: { type: object, properties: {} }
---
kind: Web.Server
metadata: { name: server }
routes:
  - path: !cel "variables.base"
    handler: !ref task
---
kind: Web.Task
metadata: { name: task }
`;
    const rowOf = async (variable: string) => {
      const url = "/app/telo.yaml";
      const source: ManifestSource = {
        supports: () => true,
        async read(at: string) {
          if (at !== url) throw new Error(`File not found: ${at}`);
          return { text: appWith(variable), source: at };
        },
        resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
      };
      const loaded = await new Loader([source]).loadGraph(url, { desugarImports: true });
      const manifests = flattenForAnalyzer(loaded);
      const registry = new AnalysisRegistry();
      new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(loaded) }, registry);
      const root = manifests.find((m) => m.kind === "Telo.Application")!;
      const options = { root, entryModule: "Web" };
      const deps = registry.moduleGraphDeps(manifests, options);
      const analysis = registry.analysisOf(manifests);
      const id = analysis.moduleGraph(deps, options).nodes.find((n) => n.name === "server")!.rows[0]!.id;
      const outlined = analysis.outline(deps, options).resources.find((r) => r.name === "server")!.rows[0]!;
      return { id, match: outlined.match };
    };

    const asString = await rowOf("variables:\n  base: { env: BASE, type: string, default: /a }\n");
    const asInteger = await rowOf("variables:\n  base: { env: BASE, type: integer, default: 1 }\n");
    const untypeable = await rowOf("");
    // The outline types the expression, so each declaration reads differently…
    expect(asString.match).toEqual({ path: { tag: "cel", source: "variables.base", type: "string" } });
    expect(asInteger.match).toEqual({ path: { tag: "cel", source: "variables.base", type: "int" } });
    expect(untypeable.match).toEqual({ path: { tag: "cel", source: "variables.base" } });
    // …while the row the graph identifies it by stays the same row.
    expect(asInteger.id).toBe(asString.id);
    expect(untypeable.id).toBe(asString.id);
  });
});

describe("what labels a trigger outside an entry list", () => {
  // A kind no analyzer code knows: its top-level matchers label every trigger
  // slot of the resource that no entry list holds.
  const cronDef = {
    kind: "Telo.Definition",
    metadata: { name: "Cron", module: "timer" },
    extends: "Telo.Service",
    schema: {
      type: "object",
      properties: {
        cron: { "x-telo-topology-role": "matcher", type: "string" },
        timezone: { "x-telo-topology-role": "matcher", type: "string", default: "UTC" },
        invoke: { "x-telo-ref": { kind: "telo.Executable", use: "trigger.inbound" } },
        store: { "x-telo-ref": { kind: "sql.Connection", use: "dependency" } },
      },
    },
  };

  const edgesOf = (cron: unknown) => {
    const graph = fixtureWith([cronDef], [
      {
        kind: "timer.Cron",
        metadata: { name: "nightly" },
        cron,
        invoke: ref("job", "run.Sequence"),
        store: ref("db", "sql.Connection"),
      } as never,
      { kind: "run.Sequence", metadata: { name: "job" }, steps: [] } as never,
      { kind: "sql.Connection", metadata: { name: "db" } } as never,
    ]);
    return graph.edgesFrom(named(graph, "nightly").id);
  };

  it("labels the trigger edge by the matcher values written, an omitted one absent, and leaves other edges unlabelled", () => {
    const edges = edgesOf("0 2 * * *");
    expect(edges.find((e) => e.slot === "invoke")!.match).toEqual({ cron: "0 2 * * *" });
    expect(edges.find((e) => e.slot === "store")!.match).toBeUndefined();
  });

  // A consumer selected by a reference — and by a filter whose value happens to
  // look like one.
  const consumerDef = {
    kind: "Telo.Definition",
    metadata: { name: "Consumer", module: "queue" },
    extends: "Telo.Service",
    schema: {
      type: "object",
      properties: {
        topic: {
          "x-telo-topology-role": "matcher",
          "x-telo-ref": { kind: "queue.Topic", use: "dependency" },
        },
        filter: { "x-telo-topology-role": "matcher", type: "object" },
        invoke: { "x-telo-ref": { kind: "telo.Executable", use: "trigger.consumer" } },
      },
    },
  };
  const topicDef = {
    kind: "Telo.Definition",
    metadata: { name: "Topic", module: "queue" },
    extends: "Telo.Provider",
    schema: { type: "object" },
  };

  const consumerMatch = (fields: Record<string, unknown>) => {
    const graph = fixtureWith([consumerDef, topicDef], [
      {
        kind: "queue.Consumer",
        metadata: { name: "orders" },
        ...fields,
        invoke: ref("job", "run.Sequence"),
      } as never,
      { kind: "queue.Topic", metadata: { name: "placed" } } as never,
      { kind: "run.Sequence", metadata: { name: "job" }, steps: [] } as never,
    ]);
    return graph.edgesFrom(named(graph, "orders").id).find((e) => e.slot === "invoke")!.match;
  };

  it("carries a reference-valued matcher as the reference written", () => {
    expect(consumerMatch({ topic: ref("placed", "queue.Topic") })).toEqual({
      topic: { tag: "ref", source: "placed" },
    });
  });

  it("reads a reference-shaped literal at a matcher no slot declares as data", () => {
    expect(consumerMatch({ filter: { kind: "Order", name: "placed" } })).toEqual({
      kind: "Order",
      name: "placed",
    });
  });
});

describe("what identifies a mount answering by host", () => {
  const hostServerDef = {
    kind: "Telo.Definition",
    metadata: { name: "HostServer", module: "web" },
    extends: "Telo.Service",
    schema: {
      type: "object",
      properties: {
        mounts: {
          "x-telo-topology-role": "entries",
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { "x-telo-topology-role": "matcher", type: "string" },
              hostnames: {
                "x-telo-topology-role": "matcher",
                type: "array",
                items: { "x-telo-ref": { kind: "web.Address", use: "dependency" } },
              },
              mount: {
                "x-telo-topology-role": "handler",
                "x-telo-ref": { kind: "telo.Mount", use: "dependency" },
              },
              guard: {
                type: "object",
                properties: {
                  invoke: { "x-telo-ref": { kind: "telo.Executable", use: "trigger.inbound" } },
                },
              },
            },
          },
        },
      },
    },
  };
  const addressDef = {
    kind: "Telo.Definition",
    metadata: { name: "Address", module: "web" },
    extends: "Telo.Provider",
    schema: { type: "object" },
  };

  const siteMount = {
    path: "/",
    hostnames: [ref("site", "web.Address")],
    mount: ref("siteApi", "http.Api"),
    guard: { invoke: ref("auth", "run.Sequence") },
  };
  const adminMount = {
    path: "/",
    hostnames: [ref("admin", "web.Address")],
    mount: ref("adminApi", "http.Api"),
  };

  const serverWith = (mounts: unknown[]) => {
    const graph = fixtureWith([hostServerDef, addressDef], [
      { kind: "web.HostServer", metadata: { name: "server" }, mounts } as never,
      { kind: "web.Address", metadata: { name: "site" } } as never,
      { kind: "web.Address", metadata: { name: "admin" } } as never,
      { kind: "http.Api", metadata: { name: "siteApi" }, routes: [] } as never,
      { kind: "http.Api", metadata: { name: "adminApi" }, routes: [] } as never,
      { kind: "run.Sequence", metadata: { name: "auth" }, steps: [] } as never,
    ]);
    return { graph, server: named(graph, "server") };
  };

  it("tells two mounts at one path apart by their hostnames, whatever their order", () => {
    const idsOf = (mounts: unknown[]) =>
      Object.fromEntries(serverWith(mounts).server.rows.map((row) => [row.target, row.id]));
    const ids = idsOf([siteMount, adminMount]);
    expect(ids.siteApi).not.toBe(ids.adminApi);
    expect(Object.values(ids).some((id) => id.includes("~"))).toBe(false);
    expect(idsOf([adminMount, siteMount])).toEqual(ids);
  });

  it("labels a guard by its mount's path and hostnames", () => {
    const { graph, server } = serverWith([siteMount, adminMount]);
    const guard = graph.edgesFrom(server.id).find((e) => e.path === "mounts[0].guard.invoke")!;
    expect(server.rows.find((row) => row.id === guard.row)!.match).toEqual({
      path: "/",
      hostnames: [{ tag: "ref", source: "site" }],
    });
  });
});

describe("an unwritten slot", () => {
  it("still carries the path a value would be written at", () => {
    // A server that declares no `notFoundHandler` at all: the slot exists
    // because the kind declares it, and filling it has to have somewhere to go.
    const graph = fixture([
      { kind: "http.Server", metadata: { name: "server" }, mounts: [] } as never,
    ]);
    const port = graph
      .nodeById(resourceId("http.Server", "server"))!
      .ports.find((p) => p.slot === "notFoundHandler.invoke")!;
    expect(port.slots).toEqual([{ path: "notFoundHandler.invoke" }]);
  });

  it("leaves an array slot to its append path rather than inventing an item", () => {
    const graph = fixture([
      { kind: "http.Server", metadata: { name: "server" }, mounts: [] } as never,
    ]);
    const port = graph
      .nodeById(resourceId("http.Server", "server"))!
      .ports.find((p) => p.slot === "mounts[].mount")!;
    expect(port.slots).toEqual([]);
    expect(port.addPath).toBe("mounts[0].mount");
  });
});

describe("append site of a list under a nested key", () => {
  const navDef = {
    kind: "Telo.Definition",
    metadata: { name: "Nav", module: "acme" },
    extends: "Telo.Service",
    schema: {
      type: "object",
      properties: {
        x: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  page: { "x-telo-ref": { kind: "telo.Mount", use: "dependency" } },
                },
              },
            },
          },
        },
      },
    },
  };
  const addPathOf = (manifest: Record<string, unknown>) =>
    fixtureWith([navDef], [{ kind: "acme.Nav", metadata: { name: "nav" }, ...manifest } as never])
      .nodeById(resourceId("acme.Nav", "nav"))!
      .ports.find((p) => p.slot === "x.items[].page")!.addPath;

  it("appends after the written items", () => {
    expect(addPathOf({ x: { items: [{ label: "a" }, { label: "b" }] } })).toBe("x.items[2].page");
  });

  it("starts at zero for an unwritten list", () => {
    expect(addPathOf({})).toBe("x.items[0].page");
  });
});

describe("ordered arrays a box can be added to", () => {
  it("declares an empty entry list, so the first entry can be added", () => {
    const graph = fixture([
      { kind: "http.Api", metadata: { name: "api" }, routes: [] } as never,
    ]);
    const node = graph.nodeById(resourceId("http.Api", "api"))!;
    expect(node.rows).toEqual([]);
    expect(node.rowArrays).toEqual([
      {
        field: "routes",
        kind: "entry",
        addEntries: [{ path: "routes[0]", members: [{ path: "routes[0]", value: {} }], unfilled: [] }],
      },
    ]);
    // …and the handler slot is still row-owned, so the box does not offer both
    // a port and an add control for the same list.
    expect(node.ports.find((p) => p.slot === "routes[].handler")!.rowOwned).toBe(true);
  });

  it("declares a step body the same way", () => {
    const graph = fixture([
      { kind: "run.Sequence", metadata: { name: "seq" }, steps: [] } as never,
    ]);
    expect(graph.nodeById(resourceId("run.Sequence", "seq"))!.rowArrays).toEqual([
      {
        field: "steps",
        kind: "step",
        addEntries: [{ path: "steps[0]", members: [{ path: "steps[0]", value: { name: "step1" } }], unfilled: [] }],
      },
    ]);
  });

  it("spells a step list whose property name holds a dot as one quoted key", () => {
    const dottedDef = {
      kind: "Telo.Definition",
      metadata: { name: "Flow", module: "acme" },
      extends: "Telo.Task",
      schema: {
        type: "object",
        properties: { "my.steps": { "x-telo-topology-role": "steps", type: "array", items: stepItems } },
      },
    };
    const graph = fixtureWith([dottedDef], [
      { kind: "acme.Flow", metadata: { name: "flow" }, "my.steps": [{ name: "first", invoke: ref("cmd", "acme.Command") }] } as never,
    ]);
    const node = graph.nodeById(resourceId("acme.Flow", "flow"))!;
    expect(node.rowArrays.map((array) => array.field)).toEqual(['["my.steps"]']);
    expect(node.rows.map((row) => ({ path: row.path, array: row.array }))).toEqual([
      { path: '["my.steps"][0]', array: '["my.steps"]' },
    ]);
  });

  it("always gives the root its boot list", () => {
    const graph = fixture([], {
      kind: "Telo.Application",
      metadata: { name: "app" },
    } as never);
    expect(graph.root!.rowArrays).toEqual([{ field: "targets", kind: "target", addEntries: [] }]);
  });
});

describe("the boot list", () => {
  const app = (targets: unknown[]) =>
    ({ kind: "Telo.Application", metadata: { name: "app" }, targets }) as never;

  it("draws an inline boot target ONCE", () => {
    // `targets` carries the step grammar, so the call graph mints a step node
    // for every entry that is not a bare `!ref`. Collecting those beside the
    // boot rows listed each inline target twice.
    const graph = fixture(
      [{ kind: "run.Sequence", metadata: { name: "migrate" }, steps: [] } as never],
      app([ref("migrate", "run.Sequence"), { name: "extra", invoke: ref("migrate", "run.Sequence") }]),
    );
    expect(graph.root!.rows.map((r) => r.path)).toEqual(["targets[0]", "targets[1]"]);
  });

  it("emits ONE edge per target, flagged as boot", () => {
    const graph = fixture(
      [
        { kind: "run.Sequence", metadata: { name: "migrate" }, steps: [] } as never,
        { kind: "http.Server", metadata: { name: "server" }, mounts: [] } as never,
      ],
      app([ref("migrate", "run.Sequence"), ref("server", "http.Server")]),
    );
    const boot = graph.edgesFrom(graph.root!.id);
    expect(boot.map((e) => e.toName)).toEqual(["migrate", "server"]);
    expect(boot.every((e) => e.boot)).toBe(true);
  });

  it("draws an Application as one whatever its metadata writes", () => {
    const written = {
      kind: "Telo.Application",
      metadata: {
        name: "app",
        xTeloGraphTemplateRoot: { kind: "Telo.Definition", name: "Fake", dispatch: "invoke" },
      },
      targets: [ref("migrate", "run.Sequence")],
    } as never;
    const graph = fixture([{ kind: "run.Sequence", metadata: { name: "migrate" }, steps: [] } as never], written);
    expect(graph.root!.display).toBeUndefined();
    expect(graph.root!.rowArrays).toEqual([{ field: "targets", kind: "target", addEntries: [] }]);
    expect(graph.root!.rows.map((r) => r.path)).toEqual(["targets[0]"]);
    expect(graph.edgesFrom(graph.root!.id).map((e) => [e.toName, e.boot])).toEqual([["migrate", true]]);
  });

  it("drops the edge when the reference is removed, leaving the row", () => {
    const graph = fixture(
      [{ kind: "run.Sequence", metadata: { name: "migrate" }, steps: [] } as never],
      app([{}]),
    );
    expect(graph.edgesFrom(graph.root!.id)).toEqual([]);
    expect(graph.root!.rows).toHaveLength(1);
  });

  it("labels each boot entry with its built-in branch: start or invoke", async () => {
    // The real built-in `targets` grammar, on the root and on a `Telo.Target`;
    // `missing` stays an unresolved `!ref` and keeps its label.
    const text = `kind: Telo.Application
metadata: { name: Boot }
targets:
  - !ref job
  - { ref: !ref job, when: !cel "true" }
  - name: greet
    invoke: !ref task
  - !ref missing
  - !ref stack
---
kind: Telo.Definition
metadata: { name: Job }
extends: Telo.Task
controllers:
  - pkg:telo/local/js?path=./nodejs/boot.mjs&local_path=./nodejs/src/index.ts#Job
schema: { type: object, properties: {} }
---
kind: Telo.Definition
metadata: { name: Task }
extends: Telo.Operation
controllers:
  - pkg:telo/local/js?path=./nodejs/boot.mjs&local_path=./nodejs/src/index.ts#Task
schema: { type: object, properties: {} }
---
kind: Boot.Job
metadata: { name: job }
---
kind: Boot.Task
metadata: { name: task }
---
kind: Telo.Target
metadata: { name: stack }
targets:
  - { ref: !ref job, when: !cel "true" }
  - invoke: !ref task
  - !ref job
`;
    const url = "/boot/telo.yaml";
    const source: ManifestSource = {
      supports: () => true,
      async read(at: string) {
        if (at !== url) throw new Error(`File not found: ${at}`);
        return { text, source: at };
      },
      resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
    };
    const loaded = await new Loader([source]).loadGraph(url, { desugarImports: true });
    const manifests = flattenForAnalyzer(loaded);
    const registry = new AnalysisRegistry();
    new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(loaded) }, registry);
    const root = manifests.find((m) => m.kind === "Telo.Application")!;
    const options = { root, entryModule: "Boot" };
    const graph = registry.analysisOf(manifests).moduleGraph(registry.moduleGraphDeps(manifests, options), options);
    const labels = (rows: { variant?: string; variantLabel?: string }[]) =>
      rows.map((r) => [r.variant, r.variantLabel]);
    expect(labels(graph.root!.rows)).toEqual([
      ["kind+name", "start"],
      ["ref", "start"],
      ["invoke", "invoke"],
      ["kind+name", "start"],
      ["kind+name", "start"],
    ]);
    const stack = graph.nodes.find((n) => n.name === "stack")!;
    expect(labels(stack.rows)).toEqual([
      ["ref", "start"],
      ["invoke", "invoke"],
      ["kind+name", "start"],
    ]);
    // A bare reference is a row of the list like the others, its edge docked on it.
    const job = graph.nodes.find((n) => n.name === "job")!.id;
    expect(stack.rows[2]).toMatchObject({
      kind: "step",
      path: "targets[2]",
      index: 2,
      target: "job",
      targetNode: job,
      dispatch: { path: "targets[2]" },
    });
    expect(graph.edgesFrom(stack.id).find((e) => e.path === "targets[2]")?.row).toBe(stack.rows[2]!.id);
  });
});

describe("reading the reference annotation", () => {
  /** A column-style slot: a value vocabulary OR a `!ref`, the sanctioned union.
   *  The annotation lives in a branch, which a hand-parser reading the node's
   *  own `x-telo-ref` cannot see. */
  const tableDef = {
    kind: "Telo.Definition",
    metadata: { name: "Table", module: "pg" },
    extends: "Telo.Provider",
    schema: {
      type: "object",
      properties: {
        columns: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: {
              type: {
                oneOf: [
                  { title: "Storage class", type: "string", enum: ["text", "integer"] },
                  { title: "Enum type", type: "object", "x-telo-ref": { kind: "pg.Enum", use: "schema" } },
                ],
              },
            },
          },
        },
      },
    },
  };
  const enumDef = {
    kind: "Telo.Definition",
    metadata: { name: "Enum", module: "pg" },
    extends: "Telo.Provider",
    schema: { type: "object", properties: {} },
  };

  it("classes a reference declared in a union BRANCH by its own use", () => {
    const graph = fixtureWith([tableDef, enumDef], [
      {
        kind: "pg.Table",
        metadata: { name: "users" },
        columns: { role: { type: ref("mood", "pg.Enum") } },
      } as never,
      { kind: "pg.Enum", metadata: { name: "mood" } } as never,
    ]);
    const port = graph.nodes.find((n) => n.name === "users")!.ports[0];
    // `schema` names a shape: no runtime relation, and never a control transfer.
    expect(port.class).toBe("shape");
    const edge = graph.edges.find((e) => e.toName === "mood")!;
    expect(edge.class).toBe("shape");
  });
});

describe("a bare name inside a declaration", () => {
  const twoModules = (extra: ResourceManifest[] = []) => [
    { kind: "sql.Command", metadata: { name: "helper", module: "A" } } as never,
    { kind: "sql.Command", metadata: { name: "helper", module: "B" } } as never,
    ...extra,
  ];

  it("resolves a CEL state read in the module that wrote it", () => {
    const graph = fixture(
      twoModules([
        {
          kind: "run.Sequence",
          metadata: { name: "seq", module: "B" },
          steps: [],
          outputs: { __tagged: true, engine: "cel", source: "resources.helper.status.done" },
        } as never,
      ]),
    );
    const edge = graph.edges.find((e) => e.class === "data")!;
    expect(graph.nodeById(edge.to!)!.module).toBe("B");
  });
});

describe("a scope's members", () => {
  const scopedDef = {
    kind: "Telo.Definition",
    metadata: { name: "Scoped", module: "run" },
    extends: "Telo.Task",
    schema: {
      type: "object",
      properties: {
        with: { "x-telo-scope": ["/steps"], type: "array", items: { type: "object" } },
        steps: { "x-telo-topology-role": "steps", type: "array", items: stepItems },
      },
    },
  };
  const valueDef = {
    kind: "Telo.Definition",
    metadata: { name: "Value", module: "run" },
    extends: "Telo.Operation",
    schema: { type: "object", properties: { value: { "x-telo-eval": "runtime" } } },
  };
  const cel = (source: string) => ({ __tagged: true, engine: "cel", source });

  /** A module-level `answer` beside a scope declaring its own `answer`, read
   *  from the holder's steps — inside data holding a `kind` key, which no
   *  reference slot makes a declaration — and from a sibling member's own field. */
  const graph = () =>
    fixtureWith([scopedDef, valueDef], [
      { kind: "run.Value", metadata: { name: "answer" }, value: 1 } as never,
      {
        kind: "run.Scoped",
        metadata: { name: "main" },
        with: [
          { kind: "run.Value", metadata: { name: "answer" }, value: 2 },
          { kind: "run.Value", metadata: { name: "reader" }, value: cel("resources.answer") },
        ],
        steps: [{ name: "read", inputs: { kind: "event", seen: cel("resources.answer") } }],
      } as never,
    ]);

  it("draws a read in the holder's region to the member it shadows with", () => {
    const g = graph();
    const holder = named(g, "main");
    const [edge] = g.edgesFrom(holder.id).filter((e) => e.class === "data");
    expect(edge.path).toBe("steps[0].inputs.seen");
    expect(g.nodeById(edge.to!)!.ownership).toBe("scoped");
  });

  it("draws a member's own read from its box, to the module-level resource", () => {
    const g = graph();
    const reader = g.nodes.find((n) => n.name === "reader")!;
    const [edge] = g.edgesFrom(reader.id).filter((e) => e.class === "data");
    expect(g.nodeById(edge.to!)!.ownership).not.toBe("scoped");
    expect(g.edgesFrom(named(g, "main").id).filter((e) => e.class === "data")).toHaveLength(1);
  });
});
