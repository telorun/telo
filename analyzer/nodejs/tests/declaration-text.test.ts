import { describe, expect, it } from "vitest";
import { PREPARED_LIMITS, readDeclaration } from "../src/declaration-text.js";
import { readPreparedDocument } from "../src/prepared-document.js";
import { readRefSlot } from "../src/ref-slot.js";
import { observeValueVisits } from "../src/yaml-document-value.js";

// The one reading of a stored document's text: what it holds, or why it cannot
// be read — never what is wrong with the declaration.

const visitsOf = (text: string): number => {
  let visits = 0;
  const stop = observeValueVisits(() => visits++);
  try {
    readDeclaration(text);
    return visits;
  } finally {
    stop();
  }
};

/** What refused `text`, each at the whole document. */
const refusal = (text: string) => {
  const { findings, document } = readDeclaration(text);
  expect(document).toBeUndefined();
  expect(findings.map((each) => each.pointer)).toEqual(findings.map(() => ""));
  return findings[0]!;
};

describe("readDeclaration", () => {
  it("answers plain data, a value behind a tag as its tag and text, and judges none of it", () => {
    const text = `kind: No.Such
x: !cel "a +"
list: [!interpolate "\${{ b }}", !literal "\${{ c }}", !ref store]
bag: !!omap [{ a: 1 }]
typed: [!!str 12, !!int "3", !!null ""]
`;
    expect(readDeclaration(text)).toEqual({
      findings: [],
      document: {
        kind: "No.Such",
        x: { __tagged: true, engine: "cel", source: "a +" },
        list: [
          { __tagged: true, engine: "interpolate", source: "${{ b }}" },
          { __tagged: true, engine: "literal", source: "${{ c }}" },
          { __tagged: true, engine: "ref", source: "store" },
        ],
        bag: { __tagged: true, engine: "!omap" },
        typed: ["12", 3, null],
      },
    });
  });

  it("holds each alias as a value of its own, the latest its name was given", () => {
    const { document } = readDeclaration("a: &x { n: 1 }\nb: *x\nc: &x { n: 2 }\nd: *x\ne: *x\n");
    expect(document).toEqual({ a: { n: 1 }, b: { n: 1 }, c: { n: 2 }, d: { n: 2 }, e: { n: 2 } });
    expect(document!.d).not.toBe(document!.e);
  });

  it("refuses a text over 256 KiB unread, with its length, and one its aliases make longer", () => {
    const text = `a: ${"é".repeat(PREPARED_LIMITS.bytes / 2)}`;
    expect(refusal(text)).toEqual({
      pointer: "",
      code: "PREPARED_LIMIT_EXCEEDED",
      message: "The document holds more than 256 KiB, an alias counted at each place it stands.",
      data: { limit: "bytes", maximum: 262_144, actual: 262_147 },
    });
    expect(visitsOf(text)).toBe(0);
    const long = `!cel "${"1 + ".repeat(45_000)}1"`;
    expect(readDeclaration(`a: &x ${long}\n`).findings).toEqual([]);
    expect(refusal(`a: &x ${long}\nb: *x\n`).data).toEqual({ limit: "bytes", maximum: 262_144 });
  });

  it("holds 5,000 expressions and not one more, each hole and each alias counted", () => {
    const list = (count: number, item = '!cel "1"') => Array.from({ length: count }, () => `- ${item}\n`).join("");
    const within = [
      (more: number) => `a:\n${list(5_000 + more)}`,
      (more: number) => `a:\n${list(2_500, '!interpolate "${{ 1 }} ${{ 2 }}"')}b:\n${more ? list(more) : "- 1\n"}`,
      (more: number) => `a: &x\n${list(100).replaceAll("- ", "  - ")}b: [${Array.from({ length: 49 }, () => "*x").join(", ")}]\nc:\n${more ? list(more) : "- 1\n"}`,
    ];
    for (const text of within) {
      expect(readDeclaration(text(0)).findings).toEqual([]);
      expect(refusal(text(1))).toMatchObject({ code: "PREPARED_LIMIT_EXCEEDED", data: { limit: "expressions", maximum: 5_000 } });
    }
  });

  it("holds 30,000 values and not one more", () => {
    const text = (values: number) => `a: [${Array.from({ length: values - 1 }, () => "1").join(",")}]`;
    expect(readDeclaration(text(30_000)).findings).toEqual([]);
    expect(refusal(text(30_001)).data).toEqual({ limit: "values", maximum: 30_000 });
  });

  it("looks at each anchor and alias once, however many there are", () => {
    const pairs = (count: number, end = "") => `a: [${Array.from({ length: count }, (_, at) => `&a${at} x, *a${at}`).join(", ")}${end}]`;
    for (const end of ["", ", *nope"]) {
      const once = visitsOf(pairs(1_000, end));
      expect(once).toBeGreaterThanOrEqual(1_000);
      expect(visitsOf(pairs(2_000, end)) / once).toBeLessThanOrEqual(2.2);
    }
  });

  // Run at every upgrade of the `yaml` package: a construct it reads in more
  // than a line's work per line stalls whoever reads a stranger's document.
  const full = (unit: string | ((at: number) => string), before = "", after = "") => {
    let text = before;
    for (let at = 0; ; at++) {
      const next = typeof unit === "string" ? unit : unit(at);
      if (text.length + next.length + after.length > PREPARED_LIMITS.bytes) return text + after;
      text += next;
    }
  };
  it.each([
    ["anchors and aliases", full((at) => `&a${at} x, *a${at}, `, "a: [", "1]")],
    ["an alias naming nothing after them", full((at) => `&a${at} x, `, "a: [", "*nope]")],
    ["repeated keys", full("a: 1\n")],
    ["over-indented documents", full(" a: 1\nb: 2\n---\n")],
    ["distinct keys", full((at) => `k${at}: 1\n`)],
    ["tags", full("!t ", "a: ", "x")],
    ["tagged items", full("- !!omap [a: 1]\n")],
    ["opening brackets", full("[")],
    ["closing brackets", full("]")],
    ["commas", full(",")],
    ["an open quote", full("a ", 'a: "')],
    ["quoted items", full("'', ", "a: [", "1]")],
    ["escapes", full("\\q", 'a: "', '"')],
    ["comments", full("# c\n")],
    ["directives", full("%TAG !a! tag:a,2026:\n", "", "---\na: 1\n")],
    ["block scalars", full((at) => `k${at}: |\n  x\n`)],
    ["one long block scalar", full("  x\n", "a: |\n")],
    ["document markers", full("---\n")],
    ["explicit keys", full("? a\n")],
  ])("reads the longest text of %s to an answer", (_name, text) => {
    expect(text.length).toBeGreaterThan(PREPARED_LIMITS.bytes - 64);
    const { findings, document } = readDeclaration(text);
    expect(findings.length > 0).toBe(document === undefined);
  }, 120_000);
});

describe("a stored document's declarations and tags", () => {
  const read = (text: string) =>
    readPreparedDocument(text, {
      resolveKind: (kind) => ({ kind }),
      references: [],
      referenceSites: (document) =>
        Object.entries(((document as Record<string, unknown>).parts ?? {}) as Record<string, unknown>).map(([key, data]) => ({
          path: `parts.${key}`,
          keys: ["parts", key],
          data,
          refs: [{ slot: readRefSlot({ "x-telo-ref": { kind: "Acme.Part", use: "dependency" } }) }],
        })) as never,
    });

  it("are at most 1,000, itself and each it writes inline counted, an alias at each place", () => {
    const parts = (count: number) =>
      `kind: Acme.Rule\nx: &p { kind: Acme.Part }\nparts:\n${Array.from({ length: count }, (_, at) => `  p${at}: ${at % 20 ? "{ kind: Acme.Part }" : "*p"}\n`).join("")}`;
    const within = read(parts(999));
    expect(within.findings).toEqual([]);
    expect(within.inlines).toHaveLength(999);
    expect(read(parts(1_000)).findings).toMatchObject([{ pointer: "", code: "PREPARED_LIMIT_EXCEEDED", data: { limit: "declarations", maximum: 1_000 } }]);
  });

  it("are refused at the value for every tag but the expressions, !literal and the plain types", () => {
    const refused = ["!!omap [{ a: 1 }]", "!!set { a }", "!!pairs [a: 1]", "!!binary aGk=", "!!timestamp 2026-01-01", "!own x"];
    for (const value of refused) {
      expect(read(`kind: Acme.Rule\nbag: { a: ${value} }\n`).findings).toMatchObject([{ pointer: "/bag/a", code: "PREPARED_TAG_UNSUPPORTED" }]);
    }
    expect(read("%TAG !o! tag:yaml.org,2002:\n---\nkind: Acme.Rule\nbag: { a: !o!omap [{ a: 1 }] }\n").findings).toMatchObject([
      {
        pointer: "/bag/a",
        message: "'/bag/a' is tagged !!omap, which a stored document cannot hold: it may hold only !cel, !interpolate and !literal.",
      },
    ]);
    expect(read("kind: Acme.Rule\nbag: { a: !!str 12 }\n").document).toMatchObject({ bag: { a: "12" } });
  });

  it("repeat no key, in !!omap and !!pairs neither", () => {
    for (const value of ["{ a: 1, a: 2 }", "!!omap [{ b: { a: 1, a: 2 } }]", "!!pairs [{ b: { a: 1, a: 2 } }]"]) {
      expect(refusal(`kind: Acme.Rule\nbag: ${value}\n`).message).toMatch(/^line 2, column \d+: This key is already written/);
    }
  });
});
