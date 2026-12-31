import type { ResourceDefinition } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { effectiveAuthorSchema, effectiveStatusSchema, type DefResolver } from "../src/extends-resolution.js";

type Body = Record<string, unknown>;

/** Kinds of `Acme`, each with the body given it, and their resolver. */
function kinds(bodies: Record<string, Body>): { of: (name: string) => ResourceDefinition; resolve: DefResolver } {
  const definitions = new Map(
    Object.entries(bodies).map(([name, body]) => [
      `Acme.${name}`,
      { kind: "Telo.Definition", metadata: { name, module: "Acme" }, ...body } as unknown as ResourceDefinition,
    ]),
  );
  return { of: (name) => definitions.get(`Acme.${name}`)!, resolve: (kind) => definitions.get(kind) };
}

const requiring = (name: string) => ({ schema: { required: [name], allOf: [{ title: name }] }, status: { required: [name] } });

describe("a kind's schemas folded along `extends`", () => {
  it("merge what each kind writes over its parent's, one with `base:` keeping its own schema and its parent's status", () => {
    const { of, resolve } = kinds({
      Root: requiring("Root"),
      Mapped: { ...requiring("Mapped"), extends: "Acme.Root", base: {} },
      Child: { ...requiring("Child"), extends: "Acme.Mapped" },
    });
    expect(effectiveAuthorSchema(of("Child"), resolve).required).toEqual(["Mapped", "Child"]);
    expect(effectiveAuthorSchema(of("Mapped"), resolve)).toBe((of("Mapped") as unknown as Body).schema);
    expect(effectiveStatusSchema(of("Child"), resolve)!.required).toEqual(["Root", "Child"]);
  });

  it("start, in a chain closing on itself, at the kind it closes on", () => {
    const { of, resolve } = kinds({
      Out: { ...requiring("Out"), extends: "Acme.A" },
      A: { ...requiring("A"), extends: "Acme.B" },
      B: { ...requiring("B"), extends: "Acme.A" },
    });
    const titles = (name: string) => effectiveAuthorSchema(of(name), resolve).allOf.map((part: { title: string }) => part.title);
    expect(titles("A")).toEqual(["A", "B", "A"]);
    expect(titles("Out")).toEqual(["A", "B", "A", "Out"]);
    expect(effectiveStatusSchema(of("B"), resolve)!.required).toEqual(["B", "A"]);
  });

  it("are read along a long chain, each kind once", () => {
    let before: number | undefined;
    for (const links of [250, 500, 1_000, 10_000]) {
      const { of, resolve } = kinds(
        Object.fromEntries(
          Array.from({ length: links }, (_, i) => {
            const declared = { properties: { same: { const: i }, ...(i === links - 1 ? { end: {} } : {}) } };
            return [`K${i}`, { schema: declared, status: declared, extends: `Acme.K${i + 1}` }];
          }),
        ),
      );
      let resolved = 0;
      const counting: DefResolver = (kind, from) => {
        resolved++;
        return resolve(kind, from);
      };
      const folded = { type: "object", properties: { same: { const: 0 }, end: {} } };
      expect(effectiveAuthorSchema(of("K0"), counting)).toEqual(folded);
      expect(effectiveStatusSchema(of("K0"), counting)).toEqual(folded);
      if (before !== undefined && links <= 1_000) expect(resolved).toBeLessThanOrEqual(2.5 * before);
      before = resolved;
    }
  });
});
