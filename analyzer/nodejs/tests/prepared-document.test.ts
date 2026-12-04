import { describe, expect, it } from "vitest";
import { readPreparedDocument, type PreparedDocumentHost } from "../src/prepared-document.js";
import { RESOLVED_REFERENCE_MARKER } from "../src/resolved-reference.js";

const reference = { kind: "Acme.Store", name: "store", [RESOLVED_REFERENCE_MARKER]: true } as never;

function host(at: string[]): PreparedDocumentHost {
  return {
    resolveKind: (kind) => ({ kind }),
    references: [{ at, fill: { reference } }],
    referenceSites: () => [],
  };
}

describe("readPreparedDocument", () => {
  it("fills a slot named __proto__ as an own member, leaving the prototype alone", () => {
    const reading = readPreparedDocument("kind: Acme.Rule\nmetadata: { name: r }\n", host(["__proto__", "store"]));
    expect(reading.findings).toEqual([]);
    const document = reading.document as unknown as Record<string, unknown>;
    expect(Object.getPrototypeOf(document)).toBe(Object.prototype);
    expect(Object.hasOwn(document, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(document, "__proto__")!.value).toMatchObject({
      store: { kind: "Acme.Store", name: "store" },
    });
    expect(({} as Record<string, unknown>).store).toBeUndefined();
  });
});
