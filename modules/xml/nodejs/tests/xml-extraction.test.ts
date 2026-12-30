import { isExtraction, type ExtractionDocument } from "@telorun/codec";
import { describe, expect, it } from "vitest";
import { createXmlExtraction } from "../src/index.js";

const bytes = (content: Uint8Array | string, charset: string | null = null): ExtractionDocument => ({
  content: typeof content === "string" ? new TextEncoder().encode(content) : content,
  charset,
  baseUrl: null,
});

const fields = { title: { select: "/n:feed/n:title", type: "text" as const } };
const namespaces = { n: "urn:acme:feed" };

describe("the XML extraction of a document's bytes", () => {
  it("reads in the declared charset and answers its media types and settings", async () => {
    const extraction = createXmlExtraction({ fields, namespaces });
    expect(isExtraction(extraction)).toBe(true);
    expect(extraction.mediaTypes()).toEqual(["application/xml", "text/xml", "application/*+xml"]);
    expect(extraction.settings()).toEqual({ fields, namespaces });
    const latin1 = Uint8Array.from('<feed xmlns="urn:acme:feed"><title>caf\u00e9</title></feed>', (c) => c.charCodeAt(0));
    expect(await extraction.extract(bytes(latin1, "iso-8859-1"))).toEqual({
      outcome: "extracted",
      fields: { title: "caf\u00e9" },
    });
  });

  it("answers a failed field with its path and selector", async () => {
    const extraction = createXmlExtraction({ fields, namespaces });
    expect(await extraction.extract(bytes('<feed xmlns="urn:acme:feed"/>'))).toMatchObject({
      outcome: "fieldFailed",
      field: "title",
      selector: "/n:feed/n:title",
    });
  });

  it.each([
    ["a cut document", "<feed><title>"],
    ["an entity declaration", '<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>'],
  ])("answers %s as malformed", async (_name, content) => {
    expect(await createXmlExtraction({ fields, namespaces }).extract(bytes(content))).toMatchObject({
      outcome: "malformed",
    });
  });

  it("throws what is not an outcome as raised", async () => {
    const extraction = createXmlExtraction({ fields: { n: { select: "nope()", type: "text" } } });
    await expect(extraction.extract(bytes("<a/>"))).rejects.toThrow("nope");
  });

  it("refuses an undeclared prefix when the extraction is built", () => {
    expect(() => createXmlExtraction({ fields })).toThrow("which 'namespaces' does not declare");
  });
});

describe("selects over a large document", () => {
  const extract = async (selects: Parameters<typeof createXmlExtraction>[0]["fields"], xml: string) => {
    const outcome = await createXmlExtraction({ fields: selects }).extract(bytes(xml));
    if (outcome.outcome !== "extracted") throw new Error(outcome.message);
    return outcome.fields;
  };

  it("answer in document order, at a cost that grows with the document and not its square", async () => {
    const numbers = Array.from({ length: 10_000 }, (_, i) => String(i));
    const xml = `<feed><title>t</title>${numbers.map((i) => `<a first="f${i}" second="s${i}">a${i}</a><b>b${i}</b>`).join("")}</feed>`;
    const started = performance.now();
    const fields = await extract(
      {
        union: { select: "//b | //a", many: true },
        attributes: { select: "//a/@second | //a/@first | //a", many: true },
        last: { select: "//b[.='b9999']" },
        rows: {
          select: "/feed/a",
          many: true,
          fields: {
            above: { select: "../title" },
            root: { select: "/feed/title" },
            sibling: { select: "ancestor::feed/a[1]/@first" },
          },
        },
      },
      xml,
    );
    // Well under a second when linear, minutes when quadratic.
    expect(performance.now() - started).toBeLessThan(30_000);
    expect(fields.union).toEqual(numbers.flatMap((i) => [`a${i}`, `b${i}`]));
    expect(fields.attributes).toEqual(numbers.flatMap((i) => [`a${i}`, `f${i}`, `s${i}`]));
    expect(fields.last).toBe("b9999");
    expect(fields.rows).toEqual(numbers.map(() => ({ above: "t", root: "t", sibling: "f0" })));
  }, 60_000);

  it("answers a path that climbs out of a record from that record's own ancestors", async () => {
    const section = (name: string) => `<section><title>${name}</title><row/><row/></section>`;
    const fields = await extract(
      {
        rows: {
          select: "//row",
          many: true,
          fields: { parent: { select: "../title" }, ancestor: { select: "ancestor::section/title" } },
        },
      },
      `<feed>${section("one")}${section("two")}</feed>`,
    );
    const row = (name: string) => ({ parent: name, ancestor: name });
    expect(fields.rows).toEqual([row("one"), row("one"), row("two"), row("two")]);
  });

  it("answers a path that climbs through a named parent from each record's own", async () => {
    const fields = await extract(
      { items: { select: "//item", many: true, fields: { name: { select: "parent::promo/../name", nullable: true } } } },
      '<shop><name>S</name><regular><item id="1"/></regular><promo><item id="2"/></promo></shop>',
    );
    expect(fields.items).toEqual([{ name: null }, { name: "S" }]);
  });
});
