import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { refuseUndeclarableExtends } from "../src/controllers/resource-definition/kind-document-guard.js";
import { createKindDocument } from "./create-kind-document.js";

/** A module kind's `extends:` may not name a built-in no module kind extends
 *  (`Telo.Executable`, `Telo.Template`), and a `Telo.Definition` /
 *  `Telo.Abstract` is held, where every resource is created, to the built-in
 *  entry's one schema. The parent is judged first, so a mistaken one is one
 *  error naming the roles. The pair with `telo check` is pinned by
 *  `tests/check-run-agreement.yaml`; the refusals' text by the vectors every
 *  runtime answers (`analyzer/role-conformance/`). */
const VECTORS = JSON.parse(
  readFileSync(new URL("../../../analyzer/role-conformance/vectors.json", import.meta.url), "utf-8"),
);
const ROLE_VECTORS = VECTORS.rows as Array<{ id: string; extends?: unknown; code: string | null; message: string | null }>;
const DISPATCH_VECTORS = VECTORS.dispatch as Array<{ id: string; extends: string; key: string; message: string }>;

describe("an extends: no module kind may name, at registration", () => {
  const refusal = (doc: Record<string, unknown>) => {
    try {
      refuseUndeclarableExtends(doc);
      return undefined;
    } catch (err) {
      const { code, message } = err as { code?: string; message?: string };
      return { code, message };
    }
  };

  it("answers every role conformance row, on a definition and an abstract", () => {
    for (const row of ROLE_VECTORS) {
      for (const kind of ["Telo.Definition", "Telo.Abstract"]) {
        const doc: Record<string, unknown> = { kind, metadata: { name: "Thing" } };
        if (Object.hasOwn(row, "extends")) doc.extends = row.extends;
        expect(refusal(doc), `${kind} ${row.id}`).toEqual(
          row.code === null
            ? undefined
            : { code: `ERR_${row.code}`, message: `${kind} 'Thing': ${row.message}` },
        );
      }
    }
  });
});

describe("the Telo.Definition schema at registration", () => {
  it("refuses a field it does not declare", async () => {
    const thing = {
      kind: "Telo.Definition",
      metadata: { name: "Thing" },
      extends: "Telo.Type",
      schema: { type: "object" },
    };
    expect(await createKindDocument(thing)).toBeUndefined();
    const refused = await createKindDocument({ ...thing, controllrs: [] });
    expect(refused?.code).toBe("ERR_RESOURCE_SCHEMA_VALIDATION_FAILED");
    expect(refused?.message).toContain("controllrs");
  });
});

describe("a template body key its role does not dispatch, at registration", () => {
  it("is refused, naming the key the role dispatches through and the role dispatching it", async () => {
    const refused = await createKindDocument({
      kind: "Telo.Definition",
      metadata: { name: "Settings" },
      extends: "Telo.Provider",
      schema: { type: "object" },
      resources: [{ kind: "Telo.Value", metadata: { name: "one" }, value: 1 }],
      invoke: { __tagged: true, engine: "ref", source: "one" },
    });
    expect(refused).toEqual({
      code: "ERR_TEMPLATE_DISPATCH_ROLE_MISMATCH",
      message: expect.stringContaining(
        "Telo.Definition 'Settings': 'invoke:' is not how a 'Telo.Provider' is dispatched — write 'provide:', or extend 'Telo.Component' or 'Telo.Operation'",
      ),
    });
  }, 60_000);

  it("answers every dispatch vector", async () => {
    for (const row of DISPATCH_VECTORS) {
      const refused = await createKindDocument({
        kind: "Telo.Definition",
        metadata: { name: "Thing" },
        extends: row.extends,
        schema: { type: "object" },
        resources: [{ kind: "Telo.Value", metadata: { name: "entry" }, value: 1 }],
        [row.key]: { __tagged: true, engine: "ref", source: "entry" },
      });
      expect(refused, row.id).toEqual({
        code: "ERR_TEMPLATE_DISPATCH_ROLE_MISMATCH",
        message: expect.stringContaining(`Telo.Definition 'Thing': ${row.message}`),
      });
    }
  }, 60_000);
});
