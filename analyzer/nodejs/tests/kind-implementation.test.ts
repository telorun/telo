import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { withModuleDocs } from "./module-doc-fixtures.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/** A concrete kind is implemented by a controller, an inherited controller or
 *  a body key its role's entry point dispatches through — and a body key is
 *  legal only for that role. */

const httpRequestKind: ResourceManifest = {
  kind: "Telo.Definition",
  metadata: { name: "Request", module: "http-client" },
  extends: "Telo.Operation",
  controllers: ["pkg:npm/request@1.0.0"],
  outputType: {
    type: "object",
    additionalProperties: false,
    properties: { body: { type: "object", additionalProperties: true } },
  },
  schema: { type: "object", additionalProperties: true },
} as unknown as ResourceManifest;

const ref = (source: string) => ({ __tagged: true, engine: "ref", source });

const definition = (name: string, fields: Record<string, unknown>, module = "test") =>
  ({
    kind: "Telo.Definition",
    metadata: { name, module },
    schema: { type: "object", additionalProperties: true },
    ...fields,
  }) as unknown as ResourceManifest;

const findings = (docs: ResourceManifest[], entry = true) =>
  new StaticAnalyzer()
    .analyze(withSyntheticPositions(entry ? withModuleDocs(docs) : docs))
    .filter((d) => ["TEMPLATE_DISPATCH_ROLE_MISMATCH", "KIND_IMPLEMENTATION_MISSING"].includes(d.code as string))
    .map((d) => [d.code, (d.data as { path?: string }).path, d.message]);

describe("a kind's template body keys", () => {
  it("refuses a key its role does not dispatch through, naming the one it does", () => {
    const wrong = definition("Wrong", {
      extends: "Telo.Operation",
      resources: [{ kind: "http-client.Request", metadata: { name: "r" } }],
      provide: ref("r"),
    });
    expect(findings([httpRequestKind, wrong])).toEqual([
      ["KIND_IMPLEMENTATION_MISSING", "", "Telo.Definition/Wrong: has no controller, no inherited controller and no 'invoke:'"],
      ["TEMPLATE_DISPATCH_ROLE_MISMATCH", "provide", "Telo.Definition/Wrong: 'provide:' is not how a 'Telo.Operation' is dispatched — write 'invoke:', or extend 'Telo.Provider'"],
    ]);
  });

  it("refuses only the key that does not belong beside one that does", () => {
    const both = definition("Both", {
      extends: "Telo.Provider",
      resources: [{ kind: "http-client.Request", metadata: { name: "r" } }],
      provide: ref("r"),
      invoke: ref("r"),
    });
    expect(findings([httpRequestKind, both])).toEqual([
      ["TEMPLATE_DISPATCH_ROLE_MISMATCH", "invoke", "Telo.Definition/Both: 'invoke:' is not how a 'Telo.Provider' is dispatched — write 'provide:', or extend 'Telo.Component' or 'Telo.Operation'"],
    ]);
  });

  it("refuses a provide: target whose provider answers nothing, since it declares no outputType", () => {
    const silent = definition("Silent", { extends: "Telo.Provider", controllers: ["pkg:npm/silent@1.0.0"] });
    const wrapper = definition("Wrapper", {
      extends: "Telo.Provider",
      resources: [{ kind: "test.Silent", metadata: { name: "inner" } }],
      provide: ref("inner"),
    });
    const refused = new StaticAnalyzer()
      .analyze(withSyntheticPositions(withModuleDocs([silent, wrapper])))
      .filter((d) => d.code === "REFERENCE_KIND_MISMATCH")
      .map((d) => [(d.data as { path?: string }).path, d.message]);
    expect(refused).toEqual([
      [
        "provide",
        "Telo.Definition/Wrapper: 'provide: !ref inner' names a provider whose kind declares no 'outputType', so its " +
          "'provide()' answers nothing — declare an 'outputType' on its kind, or provide through an operation.",
      ],
    ]);
  });

  it("reports nothing for a definition stamped with a module the analysed set holds no document of", () => {
    const dependency = definition("Wrong", { extends: "Telo.Operation", provide: ref("r") }, "dependency");
    expect(findings([httpRequestKind, dependency], false)).toEqual([]);
  });
});

describe("a kind's implementation", () => {
  it("is missing with no controller, no inherited controller and no dispatching body key", () => {
    expect(findings([definition("Empty", { extends: "Telo.Provider" })])).toEqual([
      ["KIND_IMPLEMENTATION_MISSING", "", "Telo.Definition/Empty: has no controller, no inherited controller and no 'provide:'"],
    ]);
    const holding = definition("Holding", {
      extends: "Telo.Service",
      resources: [{ kind: "http-client.Request", metadata: { name: "r" } }],
    });
    expect(findings([httpRequestKind, holding])).toEqual([
      ["KIND_IMPLEMENTATION_MISSING", "", "Telo.Definition/Holding: has no controller, no inherited controller and no 'run:' or 'targets:'"],
    ]);
  });

  it("is a controller, an inherited controller or a body key the role dispatches through", () => {
    const docs = [
      httpRequestKind,
      definition("Backed", { extends: "Telo.Provider", controllers: ["pkg:npm/example@1.0.0"] }),
      definition("Inheriting", { extends: "http-client.Request" }),
      definition("Templated", {
        extends: "Telo.Provider",
        resources: [{ kind: "http-client.Request", metadata: { name: "r" } }],
        provide: ref("r"),
      }),
      definition("Shape", { extends: "Telo.Type" }),
    ];
    expect(findings(docs)).toEqual([]);
  });
});
