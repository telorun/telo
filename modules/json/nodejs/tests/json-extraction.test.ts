import { isExtraction, type ExtractionDocument } from "@telorun/codec";
import { describe, expect, it } from "vitest";
import { createJsonExtraction } from "../src/index.js";

const bytes = (content: Uint8Array | string, charset: string | null = null): ExtractionDocument => ({
  content: typeof content === "string" ? new TextEncoder().encode(content) : content,
  charset,
  baseUrl: null,
});

const fields = { page: { pointer: "/page", fields: { title: { pointer: "/title", type: "text" as const } } } };

describe("the JSON extraction of a document's bytes", () => {
  it("reads in the declared charset and answers its media types and settings", async () => {
    const extraction = createJsonExtraction({ fields });
    expect(isExtraction(extraction)).toBe(true);
    expect(extraction.mediaTypes()).toEqual(["application/json", "application/*+json"]);
    expect(extraction.settings()).toEqual({ fields });
    const latin1 = Uint8Array.from('{"page":{"title":"caf\u00e9"}}', (c) => c.charCodeAt(0));
    expect(await extraction.extract(bytes(latin1, "iso-8859-1"))).toEqual({
      outcome: "extracted",
      fields: { page: { title: "caf\u00e9" } },
    });
  });

  it("answers a failed field with its path and selector", async () => {
    expect(await createJsonExtraction({ fields }).extract(bytes('{"page":{}}'))).toEqual({
      outcome: "fieldFailed",
      field: "page.title",
      selector: "/title",
      message: "field 'page.title' has nothing at /title",
    });
  });

  it.each([
    ["a cut document", bytes('{"page":')],
    ["undecodable bytes", bytes(Uint8Array.from([0x22, 0xff, 0x22]))],
    ["an unsupported encoding", bytes("{}", "x-unknown")],
  ])("answers %s as malformed", async (_name, document) => {
    expect(await createJsonExtraction({ fields }).extract(document)).toMatchObject({ outcome: "malformed" });
  });

  it("throws what is not an outcome as raised", async () => {
    const broken = { content: null as unknown as Uint8Array, charset: null, baseUrl: null };
    await expect(createJsonExtraction({ fields }).extract(broken)).rejects.toThrow(TypeError);
  });

  it("keeps a whole number exact to the ends of int64 and refuses one past them", async () => {
    const extraction = createJsonExtraction({ fields: { n: { pointer: "/n", type: "integer" } } });
    const read = (literal: string) => extraction.extract(bytes(`{"n":${literal}}`));
    expect(await read("-9223372036854775808")).toMatchObject({ fields: { n: -9223372036854775808n } });
    expect(await read("9.223372036854775807e18")).toMatchObject({ fields: { n: 9223372036854775807n } });
    expect(await read("-0.0")).toMatchObject({ fields: { n: 0 } });
    for (const literal of ["9223372036854775808", "1.5", "1e400", "9007199254740993.5"]) {
      expect(await read(literal)).toMatchObject({ outcome: "fieldFailed" });
    }
  });

  it("reads a number holding a long run of zeros in time that grows with its length", async () => {
    const extraction = createJsonExtraction({ fields: { n: { pointer: "/n", type: "integer" } } });
    expect(await extraction.extract(bytes(`{"n":1${"0".repeat(1_000_000)}1}`))).toMatchObject({ outcome: "fieldFailed" });
  });

  it("refuses a pointer that is not one when the extraction is built", () => {
    expect(() => createJsonExtraction({ fields: { n: { pointer: "n", type: "integer" } } })).toThrow("RFC 6901");
  });
});
