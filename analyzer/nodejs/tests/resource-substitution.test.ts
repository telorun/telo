import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * `RESOURCE_INPUT_NOT_SUBSTITUTABLE`: a library is checked against the kind its
 * resource input is constrained to, so what an import supplies may raise a code
 * that kind ties to an input of its calls nowhere the kind does not.
 */

function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
}

const CODES = `throws:
  codes:
    ERR_STALE: { description: Something newer is stored. }
    ERR_GONE: { description: The store is gone. }`;

const ACME = `kind: Telo.Library
metadata: { name: Acme }
exports: { kinds: [Put] }
---
kind: Telo.Definition
metadata: { name: Put }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#Put]
schema: { type: object, properties: { inputType: { $ref: "telo://manifest#/$defs/JsonSchema7" } } }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties: { key: { type: string }, ifMatch: { type: string, x-telo-raises: [ERR_STALE] }, limit: { type: integer } }
${CODES}
`;

/** A kind extending the put, its calls written against a contract of its own. */
const child = (name: string, properties: string, mapping: string, throws = "") => `kind: Telo.Definition
metadata: { name: ${name} }
extends: Acme.Put
schema: { type: object }
inputType: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: false, properties: ${properties} } }
inputs: ${mapping}
${throws}`;

const KEY = "key: { type: string }";
const SHOP = `kind: Telo.Library
metadata: { name: Shop }
imports: { Acme: /acme.yaml }
exports: { kinds: [Replace, Limited, Own, Handled, Plain, Router], resources: [replace] }
---
${child("Replace", `{ ${KEY} }`, `{ key: !cel "inputs.key", ifMatch: "*" }`)}
---
${child("Limited", `{ ${KEY}, limit: { type: integer, x-telo-raises: [ERR_STALE] } }`, `{ key: !cel "inputs.key" }`)}
---
${child("Own", `{ ${KEY}, strict: { type: boolean, x-telo-raises: [ERR_STALE] } }`, `{ key: !cel "inputs.key" }`)}
---
${child("Handled", `{ ${KEY} }`, `{ key: !cel "inputs.key" }`, "throws: { codes: { ERR_GONE: { description: The store is gone. } } }")}
---
kind: Telo.Definition
metadata: { name: Plain }
extends: Acme.Put
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Router }
extends: Telo.Mount
controllers: [pkg:telo/local/js?path=./x.mjs#Router]
schema:
  type: object
  properties:
    handler: { x-telo-ref: { kind: Telo.Operation, use: trigger.inbound, inputs: /inputs } }
    inputs: { type: object, additionalProperties: true, default: {}, x-telo-eval: compile }
    catches:
      type: array
      x-telo-outcome-list: catches
      x-telo-catches-for: handler
      x-telo-context:
        type: object
        properties: { error: { type: object, properties: { code: { type: string, x-telo-caught-member: code } } } }
      items: { type: object, properties: { when: { type: boolean }, status: { type: integer } } }
---
kind: Self.Replace
metadata: { name: replace }
`;

/** The library with its put's contract tied by a variable of its own. */
const TIED_ACME = `${ACME.replace("metadata: { name: Acme }", "metadata: { name: Acme }\nvariables: { tied: { type: boolean, default: true } }")
  .replace(/\ninputType:[\s\S]*?(?=\nthrows:)/, "\ninputType: !ref PutInput")}---
!if
metadata: { name: PutInput }
if: !cel "variables.tied"
then: { kind: Telo.JsonSchema, schema: { type: object, properties: { ${KEY}, ifMatch: { type: string, x-telo-raises: [ERR_STALE] } } } }
else: { kind: Telo.JsonSchema, schema: { type: object, properties: { ${KEY}, ifMatch: { type: string } } } }
`;

const STORE = `kind: Telo.Library
metadata: { name: Store }
imports: { Acme: /acme.yaml }
resources: { put: { kind: Acme.Put } }
`;

const app = (supply: string, documents: string, head = "") => `kind: Telo.Application
metadata: { name: App }
${head}
imports:
  Acme: /acme.yaml
  Shop: /shop.yaml
  Store: { source: /store.yaml, resources: { put: ${supply} } }
---
${documents}`;

async function findings(files: Record<string, string>, entry = "/app.yaml"): Promise<string[]> {
  const loader = new Loader([inMemorySource({ "/acme.yaml": ACME, "/shop.yaml": SHOP, "/store.yaml": STORE, ...files })]);
  const { diagnostics } = await analyzeLoadedGraph(await loader.loadGraph(entry, { desugarImports: true }));
  return diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { path?: string }).path}: ${d.message}`);
}

const supplied = (kind: string, rest = "") => findings({ "/app.yaml": app("!ref put", `kind: ${kind}\nmetadata: { name: put }\n${rest}`) });

const refused = (is: string, raises: string, repair = "Supply") =>
  `RESOURCE_INPUT_NOT_SUBSTITUTABLE imports.Store.resources.put: Import 'Store': resource input 'put' is ${is}, which ${raises}, while Acme.Put ` +
  "raises it only where a call writes 'ifMatch'. The library was checked against Acme.Put, so nothing in it has to catch that code. " +
  `${repair} a resource that raises it only where 'ifMatch' is written, or one whose kind handles the failure and does not list the code in its \`throws:\`.`;

describe("RESOURCE_INPUT_NOT_SUBSTITUTABLE", () => {
  it("refuses a kind replacing the contract that ties the code, which raises it at every call", async () => {
    expect(await supplied("Shop.Replace")).toEqual([refused("'put' of kind Shop.Replace", "raises 'ERR_STALE' at every call")]);
  });

  it("refuses a resource writing an input contract of its own", async () => {
    expect(await supplied("Acme.Put", `inputType: { type: object, properties: { ${KEY} } }`)).toEqual([
      refused("'put' of kind Acme.Put", "writes its own `inputType` and so raises 'ERR_STALE' at every call", "Remove that `inputType`, or supply"),
    ]);
  });

  it("refuses a kind raising the code on another input the constraint declares", async () => {
    expect(await supplied("Shop.Limited")).toEqual([refused("'put' of kind Shop.Limited", "raises 'ERR_STALE' where a call writes 'limit'")]);
  });

  it("refuses an export of another library, read off the declaration it leads to", async () => {
    expect(await findings({ "/app.yaml": app("!ref Shop.replace", "kind: Acme.Put\nmetadata: { name: other }") })).toEqual([
      refused("'Shop.replace' of kind Shop.Replace", "raises 'ERR_STALE' at every call"),
    ]);
  });

  it("leaves a resource of another kind to the kind mismatch", async () => {
    const shop = `${SHOP.replace("kinds: [", "kinds: [Other, ")}---
kind: Telo.Definition
metadata: { name: Other }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#Other]
schema: { type: object }
${CODES}
`;
    const found = await findings({ "/shop.yaml": shop, "/app.yaml": app("!ref put", "kind: Shop.Other\nmetadata: { name: put }") });
    expect(found.map((each) => each.split(" ", 1)[0])).toEqual(["RESOURCE_INPUT_KIND_MISMATCH"]);
  });

  it("refuses in the configurations supplying one", async () => {
    const chosen = app(
      `!if { if: !cel "variables.guarded", then: !ref replace, else: !ref plain }`,
      "kind: Shop.Replace\nmetadata: { name: replace }\n---\nkind: Shop.Plain\nmetadata: { name: plain }",
      "variables: { guarded: { env: GUARDED, type: boolean, default: false } }",
    );
    const found = await findings({ "/app.yaml": chosen });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^RESOURCE_INPUT_NOT_SUBSTITUTABLE .*'replace' of kind Shop\.Replace.* \(when variables\.guarded is true\)$/);
  });

  it("reads each contract as the instance naming it has it, where the application's configuration chooses it", async () => {
    // The store's own import of Acme keeps the default, so its input stays tied.
    const chosen = app("!ref put", "kind: Acme.Put\nmetadata: { name: put }", "variables: { tied: { env: TIED, type: boolean, default: true } }").replace(
      "Acme: /acme.yaml",
      'Acme: { source: /acme.yaml, variables: { tied: !cel "variables.tied" } }',
    );
    const found = await findings({ "/acme.yaml": TIED_ACME, "/app.yaml": chosen });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^RESOURCE_INPUT_NOT_SUBSTITUTABLE .* raises 'ERR_STALE' at every call.* \(when variables\.tied is false\)$/);
  });

  it("reads it through the import the supplied kind extends, and judges nothing where none can be told", async () => {
    const outer = `kind: Telo.Library
metadata: { name: Outer }
imports: { Tied: /acme.yaml, Loose: { source: /acme.yaml, variables: { tied: false } } }
exports: { kinds: [Loose.Put] }
`;
    const supplying = (parent: string) => {
      const documents = `{ kind: Telo.Definition, metadata: { name: Save }, extends: ${parent}, schema: { type: object } }\n---\n{ kind: App.Save, metadata: { name: put } }`;
      const twice = app("!ref put", documents).replace("Acme: /acme.yaml", "Acme: /acme.yaml\n  Loose: { source: /acme.yaml, variables: { tied: false } }\n  Outer: /outer.yaml");
      return findings({ "/acme.yaml": TIED_ACME, "/outer.yaml": outer, "/app.yaml": twice });
    };
    expect(await supplying("Loose.Put")).toEqual([refused("'put' of kind App.Save", "raises 'ERR_STALE' at every call")]);
    expect(await supplying("Acme.Put")).toEqual([]);
    expect(await supplying("Outer.Put")).toEqual([]);
  });

  it("takes a kind raising the code no more widely than the constraint", async () => {
    // It inherits the contract, handles the code, or raises it on an input of its own.
    expect(await supplied("Shop.Plain")).toEqual([]);
    expect(await supplied("Shop.Handled")).toEqual([]);
    expect(await supplied("Shop.Own")).toEqual([]);
  });

  it("leaves a direct call of the refused kind to its own catches", async () => {
    const direct = `kind: Telo.Application
metadata: { name: App }
imports: { Shop: /shop.yaml }
---
kind: Shop.Replace
metadata: { name: put }
---
kind: Shop.Router
metadata: { name: routes }
handler: !ref put
inputs: { key: a }
catches:
  - { when: !cel "error.code == 'ERR_GONE'", status: 503 }
  - { when: !cel "error.code == 'ERR_STALE'", status: 412 }`;
    expect(await findings({ "/app.yaml": direct })).toEqual([]);
    expect((await findings({ "/app.yaml": direct.replace(/\n.*ERR_STALE.*$/, "") })).map((found) => found.split(" ", 1)[0])).toEqual([
      "UNCOVERED_THROW_CODE",
    ]);
  });

  it("judges an input handed on as its own kind", async () => {
    const outer = (kind: string) => `kind: Telo.Library
metadata: { name: Outer }
imports: { Acme: /acme.yaml, Shop: /shop.yaml, Store: { source: /store.yaml, resources: { put: !ref held } } }
resources: { held: { kind: ${kind} } }
`;
    expect(await findings({ "/outer.yaml": outer("Acme.Put") }, "/outer.yaml")).toEqual([]);
    expect(await findings({ "/outer.yaml": outer("Shop.Replace") }, "/outer.yaml")).toEqual([
      refused("'held' of kind Shop.Replace", "raises 'ERR_STALE' at every call"),
    ]);
  });

  it("refuses at the member of a scoped import", async () => {
    const scoped = `kind: Telo.Application
metadata: { name: App }
imports: { Shop: /shop.yaml }
---
kind: Telo.Sequence
metadata: { name: job }
with:
  - kind: Shop.Replace
    metadata: { name: inner }
  - kind: Telo.Import
    metadata: { name: Store }
    source: /store.yaml
    resources: { put: !ref inner }
steps: [{ name: put, invoke: !ref inner, inputs: { key: a } }]`;
    const found = await findings({ "/app.yaml": scoped });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("RESOURCE_INPUT_NOT_SUBSTITUTABLE with[1].resources.put: Import 'Store': resource input 'put' is 'inner'");
  });
});
