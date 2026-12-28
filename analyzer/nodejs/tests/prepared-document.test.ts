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

  const read = (text: string) => readPreparedDocument(`kind: Acme.Rule\n${text}`, { ...host([]), references: [] });

  it("reads `<<` as a member of its own, and refuses one tagged as a merge", () => {
    const merged = (levels: number, key: string) =>
      `x0: &x0 { k: 1 }\n${Array.from({ length: levels }, (_, at) => `x${at + 1}: &x${at + 1} { ${key}: [*x${at}, *x${at}] }\n`).join("")}`;
    expect(read(merged(1, "<<")).document).toMatchObject({ x1: { "<<": [{ k: 1 }, { k: 1 }] } });
    expect(read(merged(1, "!!merge <<")).findings).toEqual([expect.objectContaining({ pointer: "/x1/<<", code: "PREPARED_TAG_UNSUPPORTED" })]);
    // Copied out, 18 levels are 262,144 values.
    expect(read(merged(18, "!!merge <<")).findings).toEqual([expect.objectContaining({ pointer: "", code: "MANIFEST_PARSE_FAILED", message: expect.stringContaining("aliases") })]);
  });

  it("refuses a text the lexer runs out of stack on", () => {
    expect(read(`value: ${"!t ".repeat(50_000)}x\n`).findings).toEqual([expect.objectContaining({ pointer: "", code: "MANIFEST_PARSE_FAILED" })]);
  });
});
