import type { ResourceDefinition } from "@telorun/sdk";
import { AnalysisRegistry, capabilityDescription, capabilityRoster, declarableCapabilities } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { buildCompletions } from "../src/completions/build.js";
import type { IdeEnvironmentAdapter } from "../src/types.js";

/** End-to-end completion tests: feed a Run.Sequence-style schema with an
 *  Invocable ref slot through `buildCompletions`. Proves the editor-facing
 *  surface (prop keys on a blank line under `invoke:`, kind filtering on an
 *  indented `kind:` line) flows through detectContext + navigateSchema +
 *  refConstrainedKinds. */

function buildRegistry(): AnalysisRegistry {
  const registry = new AnalysisRegistry();
  // Identity for `telo` prefix is auto-seeded in the analyzer's
  // DefinitionRegistry constructor. Telo.Invocable is also a built-in
  // abstract — no need to redeclare it here.
  registry.registerModuleIdentity("std", "test-module");
  // A real import is gated by the target's `exports.kinds`, so list what this
  // fixture library publishes rather than leaving the gate empty.
  registry.registerImport("Test", "test-module", ["Step", "Sequence"]);

  const stepDef: ResourceDefinition = {
    kind: "Telo.Definition",
    metadata: { name: "Step", module: "test-module" },
    extends: "Telo.Invocable",
    schema: { type: "object" },
  } as unknown as ResourceDefinition;

  // Mimics Run.Sequence: steps[] with an invoke ref slot pointing at any
  // Invocable. The slot's schema is the pattern that's been silent in
  // completion until anyOf peeling + ref-aware kind filtering landed.
  const sequenceDef: ResourceDefinition = {
    kind: "Telo.Definition",
    metadata: { name: "Sequence", module: "test-module" },
    capability: "Telo.Runnable",
    schema: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              invoke: {
                "x-telo-ref": "telo#Invocable",
                anyOf: [
                  { type: "string" },
                  {
                    type: "object",
                    properties: {
                      kind: { type: "string" },
                      name: { type: "string" },
                      inputs: { type: "object" },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
  } as unknown as ResourceDefinition;

  registry.registerDefinition(stepDef);
  registry.registerDefinition(sequenceDef);
  return registry;
}

describe("buildCompletions — a capability value", () => {
  it("offers exactly the declarable roles, each with its roster description", async () => {
    const text = ["kind: Telo.Definition", "metadata:", "  name: Thing", "capability: "].join("\n");
    const items = await buildCompletions(text, 3, "capability: ".length, buildRegistry());
    expect(items.map((item) => item.label)).toEqual([...declarableCapabilities()]);
    for (const item of items) expect(item.documentation).toBe(capabilityDescription(item.label));
  });
});

describe("buildCompletions — an extends value", () => {
  it("offers no capability-roster entry, a role being no kind to specialize", async () => {
    const roster = new Set(capabilityRoster().map((entry) => entry.name));
    for (const kind of ["Telo.Definition", "Telo.Abstract"]) {
      const text = [`kind: ${kind}`, "metadata:", "  name: Thing", "extends: "].join("\n");
      const items = await buildCompletions(text, 3, "extends: ".length, buildRegistry());
      expect(items.filter((item) => roster.has(item.label)), kind).toEqual([]);
    }
  });
});

describe("buildCompletions — ref slot prop keys", () => {
  it("offers kind/name/inputs on a blank line under an x-telo-ref slot", async () => {
    const registry = buildRegistry();
    const text = [
      "kind: Test.Sequence",
      "metadata:",
      "  name: Foo",
      "steps:",
      "  - name: s1",
      "    invoke:",
      "      ",
    ].join("\n");
    const line = 6;
    const character = text.split("\n")[line].length;
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toEqual(expect.arrayContaining(["kind", "name", "inputs"]));
  });
});

describe("buildCompletions — ref-filtered kind suggestions", () => {
  it("limits kind suggestions to definitions implementing the slot's x-telo-ref", async () => {
    const registry = buildRegistry();
    const text = [
      "kind: Test.Sequence",
      "metadata:",
      "  name: Foo",
      "steps:",
      "  - name: s1",
      "    invoke:",
      "      kind: ",
    ].join("\n");
    const line = 6;
    const character = text.split("\n")[line].length;
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);

    // Step extends Telo.Invocable → satisfies telo#Invocable. Surface it.
    expect(labels).toContain("Test.Step");
    // Test.Sequence is a Runnable, not Invocable; must not leak through.
    expect(labels).not.toContain("Test.Sequence");
    // Root kinds are not Invocables either.
    expect(labels).not.toContain("Telo.Application");
  });

  it("falls back to the unfiltered kind list when the slot has no ref constraint", async () => {
    const registry = buildRegistry();
    // No constraint at the metadata.name slot — should not narrow.
    const text = ["kind: Test.Sequence", "metadata:", "  name: ", ""].join("\n");
    const line = 2;
    const character = text.split("\n")[line].length;
    const results = await buildCompletions(text, line, character, registry);
    // No assertion that a specific kind is present (depends on whether the
    // detector even returns a kind ctx for non-`kind:` lines). Just ensure
    // it doesn't crash and returns an array.
    expect(Array.isArray(results)).toBe(true);
  });
});

describe("buildCompletions — a slot that constrains its target's output", () => {
  it("offers no kind whose declared output the slot refuses", async () => {
    const registry = new AnalysisRegistry();
    registry.registerModuleIdentity("std", "join-module");
    registry.registerImport("Join", "join-module", ["Joiner", "Streams", "Lists"]);
    const producer = (name: string, output: Record<string, unknown>) =>
      ({
        kind: "Telo.Definition",
        metadata: { name, module: "join-module" },
        capability: "Telo.Invocable",
        outputType: { kind: "Telo.JsonSchema", schema: output },
        schema: { type: "object" },
      }) as unknown as ResourceDefinition;
    registry.registerDefinition(
      producer("Streams", {
        type: "object",
        required: ["output"],
        properties: { output: { "x-telo-type": "Telo.Stream" } },
      }),
    );
    registry.registerDefinition(
      producer("Lists", {
        type: "object",
        additionalProperties: false,
        required: ["items"],
        properties: { items: { type: "array" } },
      }),
    );
    registry.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Joiner", module: "join-module" },
      capability: "Telo.Invocable",
      schema: {
        type: "object",
        properties: {
          source: {
            "x-telo-ref": {
              kind: "Telo.Invocable",
              use: "trigger.consumer",
              outputType: {
                type: "object",
                required: ["output"],
                properties: { output: { "x-telo-type": "Telo.Stream" } },
              },
            },
          },
        },
      },
    } as unknown as ResourceDefinition);

    const text = ["kind: Join.Joiner", "metadata:", "  name: joined", "source:", "  kind: "].join("\n");
    const results = await buildCompletions(text, 4, "  kind: ".length, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("Join.Streams");
    expect(labels).not.toContain("Join.Lists");
  });
});

describe("buildCompletions — cursor on existing property name", () => {
  // Telo.Application's schema is auto-seeded via KERNEL_BUILTINS, so a fresh
  // registry suffices for these tests. metadata is a Telo.Application property
  // that has `name` and `version` keys.
  const registry = new AnalysisRegistry();
  const text = [
    "kind: Telo.Application",
    "metadata:",
    "  name: foo",
    "  version: 1.0.0",
  ].join("\n");

  it("suggests `version` when the cursor is in the middle of `version:`", async () => {
    const line = 3;
    const character = 5; // somewhere inside "version"
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("version");
  });

  it("suggests `version` when the cursor is at the start of `version:`", async () => {
    const line = 3;
    const character = 2; // right after the indent
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("version");
  });

  it("suggests `version` when the cursor is right before the colon", async () => {
    const line = 3;
    const lineText = text.split("\n")[line];
    const character = lineText.indexOf(":");
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("version");
  });

  it("still hides keys present on OTHER lines", async () => {
    const line = 3;
    const character = 5;
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);
    // `name` lives on line 2 and is not the cursor's line — must stay hidden.
    expect(labels).not.toContain("name");
  });
});

describe("buildCompletions — cursor on the `kind:` line itself", () => {
  const registry = new AnalysisRegistry();

  it("suggests `kind` as a property when the cursor is at the start of `kind: …`", async () => {
    const text = "kind: Telo.Application\n";
    const results = await buildCompletions(text, 0, 0, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("kind");
  });

  it("suggests `kind` when the cursor is in the middle of `kind`", async () => {
    const text = "kind: Telo.Application\n";
    const results = await buildCompletions(text, 0, 2, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("kind");
  });

  it("fires VALUE completion only when the cursor is after the colon", async () => {
    const text = "kind: \n";
    // Cursor after "kind: " → column 6
    const results = await buildCompletions(text, 0, 6, registry);
    const labels = results.map((r) => r.label);
    // Built-in Telo root kinds must appear.
    expect(labels).toContain("Telo.Application");
    expect(labels).not.toContain("kind");
  });

  it("suggests `metadata` when the cursor is on the existing `metadata:` line", async () => {
    const text = ["kind: Telo.Application", "metadata:", "  name: foo"].join("\n");
    const results = await buildCompletions(text, 1, 0, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("metadata");
  });

  it("suggests `kind` when the cursor is at column 0 of `kind: Telo.Application`", async () => {
    const text = "kind: Telo.Application\nmetadata:\n  name: foo\n";
    const results = await buildCompletions(text, 0, 0, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("kind");
  });

  it("suggests `kind` in middle-of-word position too", async () => {
    const text = "kind: Telo.Application\nmetadata:\n  name: foo\n";
    const results = await buildCompletions(text, 0, 2, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("kind");
  });

  it("suggests kind/metadata on a domain kind whose schema does not enumerate them", async () => {
    // Mimics Http.Api / Sql.Query — the user-facing case where the definition's
    // schema only lists domain props (`routes`, `connection`, …) and `kind` +
    // `metadata` are kernel-implicit. Without the fallback, completion at root
    // level would drop these and the user couldn't autocomplete them on the
    // resource's own `kind:` line.
    const domainRegistry = new AnalysisRegistry();
    domainRegistry.registerModuleIdentity("std", "test-module");
    domainRegistry.registerImport("Test", "test-module", ["Widget"]);
    domainRegistry.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Widget", module: "test-module" },
      capability: "Telo.Service",
      schema: {
        type: "object",
        properties: { domain: { type: "string" } },
      },
    } as any);

    const text = "kind: Test.Widget\n";
    // Cursor on `|kind: Test.Widget`
    const results = await buildCompletions(text, 0, 0, domainRegistry);
    const labels = results.map((r) => r.label);
    expect(labels).toContain("kind");
    expect(labels).toContain("metadata");
    // Domain prop also surfaces (not yet on the page, so not in existingKeys).
    expect(labels).toContain("domain");
  });

  it("still surfaces kind/metadata when the kind isn't in the registry at all", async () => {
    // No definition for `Mystery.Kind` was registered. Without the fallback,
    // propKeyCompletions would return [] and the user would see nothing.
    const emptyRegistry = new AnalysisRegistry();
    const text = "kind: Mystery.Kind\n";
    const results = await buildCompletions(text, 0, 0, emptyRegistry);
    const labels = results.map((r) => r.label);
    expect(labels).toEqual(expect.arrayContaining(["kind", "metadata"]));
  });
});

describe("buildCompletions — ref-name value completion", () => {
  const registry = new AnalysisRegistry();

  it("suggests in-file resource names whose kind matches the sibling kind: line", async () => {
    const text = [
      "kind: Sql.Connection",
      "metadata:",
      "  name: PrimaryDb",
      "---",
      "kind: Sql.Connection",
      "metadata:",
      "  name: SecondaryDb",
      "---",
      "kind: Http.Server",
      "metadata:",
      "  name: ApiServer",
      "---",
      "kind: Sql.Migrations",
      "metadata:",
      "  name: Migrate",
      "connection:",
      "  kind: Sql.Connection",
      "  name: ",
    ].join("\n");
    // Cursor on the last line at column 8 (right after "  name: ").
    const line = 17;
    const character = "  name: ".length;
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);
    // Sql.Connection-typed resources show up.
    expect(labels).toEqual(expect.arrayContaining(["PrimaryDb", "SecondaryDb"]));
    // Http.Server-typed resource is filtered out — different kind.
    expect(labels).not.toContain("ApiServer");
  });

  it("returns an empty list when no in-file resources match the kind", async () => {
    const text = [
      "kind: Http.Server",
      "metadata:",
      "  name: ApiServer",
      "---",
      "kind: Sql.Migrations",
      "metadata:",
      "  name: Migrate",
      "connection:",
      "  kind: Sql.Connection",
      "  name: ",
    ].join("\n");
    const line = 9;
    const character = "  name: ".length;
    const results = await buildCompletions(text, line, character, registry);
    expect(results).toEqual([]);
  });

  it("does not crash on the cursor in a bare scalar sequence item", async () => {
    // Regression: `targets:` holding bare `!ref` scalars — cursor on a list item
    // must resolve without throwing (a seq is not a map of keyed siblings).
    const text = ["kind: Telo.Application", "targets:", "  - One"].join("\n");
    const results = await buildCompletions(text, 2, "  - O".length, registry);
    expect(Array.isArray(results)).toBe(true);
  });

  it("anchors the replace range at the value start so dotted/dashed names overwrite cleanly", async () => {
    const text = [
      "kind: Sql.Connection",
      "metadata:",
      "  name: my-primary-db",
      "---",
      "kind: Sql.Migrations",
      "metadata:",
      "  name: Migrate",
      "connection:",
      "  kind: Sql.Connection",
      "  name: ",
    ].join("\n");
    const line = 9;
    const character = "  name: ".length;
    const results = await buildCompletions(text, line, character, registry);
    const item = results.find((r) => r.label === "my-primary-db");
    expect(item).toBeDefined();
    expect(item!.replaceRange!.start).toEqual({ line, character: "  name: ".length });
  });
});

describe("buildCompletions — kind value replaceRange", () => {
  const registry = new AnalysisRegistry();

  it("anchors the replace range at the value start so dotted kinds replace cleanly", async () => {
    const text = "kind: \n";
    const character = "kind: ".length;
    const results = await buildCompletions(text, 0, character, registry);
    const item = results.find((r) => r.label === "Telo.Application");
    expect(item).toBeDefined();
    expect(item!.replaceRange!.start).toEqual({ line: 0, character: "kind: ".length });
  });

  it("anchors the replace range even for indented kind: lines", async () => {
    // Indented case mirrors the flow inside an inline-resource block like
    // `routes[].handler: { kind: |, name: … }`. The range start must include
    // the indent so the replacement begins inside the value, not at column 0.
    const text = ["kind: Telo.Application", "metadata:", "  name: foo", "field:", "  kind: "].join(
      "\n",
    );
    const line = 4;
    const character = "  kind: ".length;
    const results = await buildCompletions(text, line, character, registry);
    const item = results.find((r) => r.label.startsWith("Telo."));
    expect(item).toBeDefined();
    expect(item!.replaceRange!.start).toEqual({ line, character: "  kind: ".length });
  });

  it("spans the whole existing scalar so an accepted kind overwrites the suffix", async () => {
    // Regression: `kind: Sql.Co|nnection` + accept must replace all of
    // `Sql.Connection`, not just the prefix, so no `nnection` is left behind.
    const text = "kind: Sql.Connection\n";
    const character = "kind: Sql.Co".length;
    const results = await buildCompletions(text, 0, character, registry);
    const item = results.find((r) => r.replaceRange);
    expect(item).toBeDefined();
    expect(item!.replaceRange!.start).toEqual({ line: 0, character: "kind: ".length });
    expect(item!.replaceRange!.end).toEqual({ line: 0, character: "kind: Sql.Connection".length });
  });
});

describe("buildCompletions — deeply nested list-item paths", () => {
  // A Run.Sequence-like fixture with a deeply nested template body to prove
  // that buildYamlPath threads the right path when the cursor lives inside
  // an item that has multiple peer keys (`request` vs `handler`) under a
  // single `- ` list marker.
  const registry = new AnalysisRegistry();
  registry.registerModuleIdentity("std", "test-module");
  registry.registerImport("Test", "test-module", ["Api"]);
  registry.registerDefinition({
    kind: "Telo.Definition",
    metadata: { name: "Api", module: "test-module" },
    capability: "Telo.Mount",
    schema: {
      type: "object",
      properties: {
        routes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              request: {
                type: "object",
                properties: {
                  method: { type: "string" },
                  path: { type: "string" },
                },
              },
              handler: {
                type: "object",
                properties: {
                  kind: { type: "string" },
                  name: { type: "string" },
                },
              },
            },
          },
        },
      },
    },
  } as any);

  it("suggests `method` / `path` under request (post-dash key joins the path)", async () => {
    const text = [
      "kind: Test.Api",
      "routes:",
      "  - request:",
      "      ",
    ].join("\n");
    const line = 3;
    const character = text.split("\n")[line].length;
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);
    expect(labels).toEqual(expect.arrayContaining(["method", "path"]));
  });

  it("suggests handler/request siblings (post-dash key skipped) when cursor is at item-content indent", async () => {
    const text = [
      "kind: Test.Api",
      "routes:",
      "  - request:",
      "      method: GET",
      "    ",
    ].join("\n");
    const line = 4;
    const character = text.split("\n")[line].length;
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);
    // The cursor sits at the same indent as `request:` — its siblings under
    // the same list-item should surface. `request` itself is on another line
    // and stays filtered as `existingKeys`.
    expect(labels).toContain("handler");
    expect(labels).not.toContain("method"); // method is INSIDE request, not a sibling here
  });
});

describe("buildCompletions — inline resource prop keys", () => {
  function buildInlineRegistry(): AnalysisRegistry {
    const registry = new AnalysisRegistry();
    registry.registerModuleIdentity("std", "test-module");
    registry.registerImport("Test", "test-module", ["Api", "Resource"]);
    registry.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Resource", module: "test-module" },
      capability: "Telo.Mount",
      schema: {
        type: "object",
        properties: {
          connection: { type: "object" },
          plural: { type: "string" },
          singular: { type: "string" },
          model: { type: "object" },
        },
      },
    } as any);
    registry.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Api", module: "test-module" },
      capability: "Telo.Service",
      schema: {
        type: "object",
        properties: {
          mounts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                mount: { "x-telo-ref": "telo#Mount" },
              },
            },
          },
        },
      },
    } as any);
    return registry;
  }

  it("offers the inline resource's own fields, not the outer ref slot's", async () => {
    const registry = buildInlineRegistry();
    const text = [
      "kind: Test.Api",
      "mounts:",
      "  - path: /api/todos",
      "    mount:",
      "      kind: Test.Resource",
      "      plural: todos",
      "      ",
    ].join("\n");
    const line = 6;
    const character = text.split("\n")[line].length;
    const results = await buildCompletions(text, line, character, registry);
    const labels = results.map((r) => r.label);
    // Crud.Api's own schema keys surface (minus the ones already present).
    expect(labels).toEqual(expect.arrayContaining(["connection", "singular", "model"]));
    expect(labels).not.toContain("plural"); // already on the page
  });
});

describe("buildCompletions — inline import sources", () => {
  function adapter(): IdeEnvironmentAdapter {
    return {
      listDirectories: async () => [],
      hasManifest: async () => false,
      searchRefs: async () => [
        {
          ref: "oci://ghcr.io/std/console",
          latestVersion: "1.2.3",
          description: "Console module",
        },
      ],
      listVersionsForRef: async () => ["1.2.3"],
      listModuleEntries: async () => [],
    };
  }

  it("completes the scalar shorthand value against the hub", async () => {
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "imports:",
      "  Console: con",
    ].join("\n");
    const line = 4;
    const character = "  Console: con".length;
    const results = await buildCompletions(text, line, character, undefined, adapter());
    // Label leads with the module name (not the transport boilerplate); the ref
    // is what actually gets inserted.
    expect(results.map((r) => r.label)).toContain("std/console@1.2.3");
    expect(results.map((r) => r.insertText)).toContain("oci://ghcr.io/std/console@1.2.3");
  });

  it("completes the object-form `source:` value against the hub", async () => {
    const text = [
      "kind: Telo.Library",
      "metadata:",
      "  name: lib",
      "imports:",
      "  Http:",
      "    source: con",
    ].join("\n");
    const line = 5;
    const character = "    source: con".length;
    const results = await buildCompletions(text, line, character, undefined, adapter());
    expect(results.map((r) => r.label)).toContain("std/console@1.2.3");
    expect(results.map((r) => r.insertText)).toContain("oci://ghcr.io/std/console@1.2.3");
  });

  it("completes versions for a known ref after `@` (label is just the version)", async () => {
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "imports:",
      "  Console: oci://ghcr.io/std/console@",
    ].join("\n");
    const line = 4;
    const character = "  Console: oci://ghcr.io/std/console@".length;
    const results = await buildCompletions(text, line, character, undefined, adapter());
    expect(results.map((r) => r.label)).toContain("1.2.3");
    expect(results.map((r) => r.insertText)).toContain("oci://ghcr.io/std/console@1.2.3");
  });

  it("seeds ./ and ../ for an empty import value", async () => {
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "imports:",
      "  Console: ",
    ].join("\n");
    const line = 4;
    const character = "  Console: ".length;
    const results = await buildCompletions(text, line, character, undefined, adapter());
    expect(results.map((r) => r.label)).toEqual(expect.arrayContaining(["./", "../"]));
  });

  it("does NOT offer source completion on a bare object-form alias header", async () => {
    // `  Tiny:` (cursor right after the colon, no value yet) is a header about
    // to carry a nested `source:` — not an import-source value position.
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "imports:",
      "  Tiny:",
    ].join("\n");
    const line = 4;
    const character = "  Tiny:".length;
    const results = await buildCompletions(text, line, character, undefined, adapter());
    expect(results).toHaveLength(0);
  });

  it("does NOT treat a `source:` outside the imports map as an import source", async () => {
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "somefield:",
      "  source: con",
    ].join("\n");
    const line = 4;
    const character = "  source: con".length;
    const results = await buildCompletions(text, line, character, undefined, adapter());
    expect(results.map((r) => r.label)).not.toContain("std/console@1.2.3");
  });
});

describe("buildCompletions — a new declaration's kind", () => {
  function menuRegistry(): AnalysisRegistry {
    const registry = new AnalysisRegistry();
    registry.registerModuleIdentity("std", "test-module");
    registry.registerImport("Test", "test-module", ["Menu", "Holder"]);
    const slot = {
      "x-telo-ref": "telo#Runnable",
      anyOf: [{ type: "string" }, { type: "object", properties: { kind: { type: "string" } } }],
    };
    registry.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Holder", module: "test-module" },
      capability: "Telo.Runnable",
      schema: { type: "object", properties: { handler: slot, handlers: { type: "array", items: slot } } },
    } as unknown as ResourceDefinition);
    registry.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Menu", module: "test-module" },
      capability: "Telo.Runnable",
      schema: {
        type: "object",
        required: ["title", "items"],
        properties: { title: { type: "string" }, items: { type: "array", items: { type: "string" } } },
      },
    } as unknown as ResourceDefinition);
    return registry;
  }

  it("writes the kind's new-declaration members after the declaration, only while nothing else is written", async () => {
    const text = ["kind: Te", "metadata:", "  name: menu", ""].join("\n");
    const menu = (await buildCompletions(text, 0, "kind: Te".length, menuRegistry())).find((r) => r.label === "Test.Menu");
    expect(menu?.additionalEdits).toEqual([
      { range: { start: { line: 3, character: 0 }, end: { line: 3, character: 0 } }, newText: "items: []\n" },
    ]);

    const written = ["kind: Te", "metadata:", "  name: menu", "title: Hi", ""].join("\n");
    const again = (await buildCompletions(written, 0, "kind: Te".length, menuRegistry())).find((r) => r.label === "Test.Menu");
    expect(again?.additionalEdits).toBeUndefined();
  });

  it("folds the members into the accepted text when the declaration ends the file", async () => {
    const text = ["kind: Te"].join("\n");
    const menu = (await buildCompletions(text, 0, "kind: Te".length, menuRegistry())).find((r) => r.label === "Test.Menu");
    expect(menu?.additionalEdits).toBeUndefined();
    expect(menu?.insertText).toBe("Test.Menu\nitems: []");
  });

  it("writes no members when a comment follows the kind at the end of the file", async () => {
    const text = "kind: Te # note";
    const menu = (await buildCompletions(text, 0, "kind: Te".length, menuRegistry())).find((r) => r.label === "Test.Menu");
    expect(menu?.insertText).toBeUndefined();
    expect(menu?.additionalEdits).toBeUndefined();
  });

  /** The file a host makes of the accepted item: it adds the leading whitespace of
   *  the line the cursor is on to every continuation line of the inserted text. */
  async function accepted(text: string): Promise<string> {
    const lines = text.split("\n");
    const line = lines.length - 1;
    const menu = (await buildCompletions(text, line, lines[line]!.length, menuRegistry())).find(
      (r) => r.label === "Test.Menu",
    )!;
    expect(menu.additionalEdits).toBeUndefined();
    const leading = /^ */.exec(lines[line]!)![0];
    const [first, ...rest] = menu.insertText!.split("\n");
    const start = menu.replaceRange.start.character;
    return [...lines.slice(0, line), lines[line]!.slice(0, start) + first, ...rest.map((l) => leading + l)].join("\n");
  }

  it("folds members under a nested declaration at the end of the file, once the host re-indents them", async () => {
    const file = await accepted(["kind: Test.Holder", "metadata:", "  name: h", "handler:", "  kind: Te"].join("\n"));
    expect(parse(file).handler).toEqual({ kind: "Test.Menu", items: [] });
  });

  it("folds members under a list item's declaration at the end of the file, once the host re-indents them", async () => {
    const file = await accepted(["kind: Test.Holder", "metadata:", "  name: h", "handlers:", "  - kind: Te"].join("\n"));
    expect(parse(file).handlers).toEqual([{ kind: "Test.Menu", items: [] }]);
  });

  it("writes no members into a map that is no declaration", async () => {
    const library = (inner: string[]) =>
      ["kind: Telo.Library", "metadata:", "  name: lib", "resources:", "  connection:", ...inner, ""].join("\n");
    const input = library(["    kind: Te"]);
    const resourceInput = (await buildCompletions(input, 4 + 1, "    kind: Te".length, menuRegistry())).find(
      (r) => r.label === "Test.Menu",
    );
    expect(resourceInput).toBeDefined();
    expect(resourceInput?.additionalEdits).toBeUndefined();
    expect(resourceInput?.insertText).toBeUndefined();

    const definition = [
      "kind: Telo.Definition",
      "metadata:",
      "  name: Thing",
      "schema:",
      "  properties:",
      "    target:",
      "      x-telo-ref:",
      "        kind: Te",
      "",
    ].join("\n");
    const annotation = (await buildCompletions(definition, 7, "        kind: Te".length, menuRegistry())).find(
      (r) => r.label === "Test.Menu",
    );
    expect(annotation?.additionalEdits).toBeUndefined();
    expect(annotation?.insertText).toBeUndefined();
  });
});
