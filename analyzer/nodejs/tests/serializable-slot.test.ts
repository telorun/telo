import { describe, expect, it } from "vitest";
import {
  isMultipartFileMember,
  liveValueIn,
  serializableAnnotationProblems,
  serializableProblems,
} from "../src/serializable-slot.js";

const stream = { "x-telo-type": { name: "Telo.Stream", of: "Telo.Bytes" } };

describe("liveValueIn", () => {
  it("finds a live value at any depth, naming the path to it", () => {
    expect(liveValueIn({ type: "object", properties: { body: stream } })).toEqual({
      path: "/body",
      type: "Telo.Stream",
    });
    expect(liveValueIn({ type: "array", items: { anyOf: [{ type: "string" }, stream] } })?.path).toBe("/*");
    expect(liveValueIn({ type: "object", additionalProperties: { allOf: [stream] } })?.path).toBe("/*");
    expect(liveValueIn({ patternProperties: { "^x": { oneOf: [stream] } } })?.path).toBe("/*");
    expect(
      liveValueIn({ type: "object", properties: { part: { $ref: "#/$defs/Part" } }, $defs: { Part: stream } })?.path,
    ).toBe("/part");
    const named = { type: "object", properties: { inner: stream } };
    expect(
      liveValueIn({ type: "array", items: { $ref: "telo:Lib/Inner" } }, (id) =>
        id === "telo:Lib/Inner" ? named : undefined,
      )?.path,
    ).toBe("/*/inner");
  });

  it("reads a plain or instance value type as data, and ends on a recursive shape", () => {
    const tree: Record<string, any> = {
      type: "object",
      properties: { at: { "x-telo-type": "Telo.Timestamp" }, children: { type: "array", items: { $ref: "#" } } },
    };
    expect(liveValueIn(tree)).toBeUndefined();
  });
});

describe("serializableProblems", () => {
  const kind = (mark: unknown) => ({
    type: "object",
    properties: { shape: { "x-telo-ref": { kind: "Telo.Type", use: "schema" }, "x-telo-serializable": mark } },
  });
  const problems = (mark: unknown, shape: Record<string, any>) =>
    serializableProblems(kind(mark), { shape }, (value) => value as Record<string, any>);
  const strings = { "x-telo-type": { name: "Telo.Stream", of: "Telo.String" } };

  it("sends a top-level byte stream, or a top-level list of them, as a part of a multipart body", () => {
    const shape = { type: "object", properties: { file: stream, files: { type: "array", items: stream }, name: { type: "string" } } };
    expect(problems("multipart/form-data", shape)).toEqual([]);
    expect(problems(true, shape).map((problem) => problem.live.path)).toEqual(["/file"]);
  });

  it("refuses every other live value of a multipart body, naming where to move it", () => {
    const nested = problems("multipart/form-data", { type: "object", properties: { meta: { type: "object", properties: { file: stream } } } });
    expect(nested.map((problem) => problem.live.path)).toEqual(["/meta/file"]);
    expect(nested[0]!.message).toBe(
      "'shape' names a shape sent as multipart/form-data, but it holds a live Telo.Stream at /meta/file — only a " +
        "top-level byte stream, or a top-level list of them, is sent as a part of its own; move it there, or declare " +
        "it as the data it carries.",
    );
    expect(problems("multipart/form-data", { type: "object", properties: { lines: strings } }).map((p) => p.live.path)).toEqual(["/lines"]);
    expect(
      problems("multipart/form-data", { type: "object", properties: { rows: { type: "array", items: { type: "object", properties: { file: stream } } } } }).map(
        (p) => p.live.path,
      ),
    ).toEqual(["/rows/*/file"]);
  });

  it("reads a top-level file member as a byte stream or a list of byte streams only", () => {
    expect(
      [stream, { type: ["array", "null"], items: stream }, strings, { items: stream }, { type: "array", items: strings }].map(isMultipartFileMember),
    ).toEqual([true, true, false, false, false]);
  });
});

describe("serializableAnnotationProblems", () => {
  it("accepts the annotation on a shape slot and refuses it anywhere else, or as anything but true or multipart/form-data", () => {
    const problems = serializableAnnotationProblems({
      type: "object",
      properties: {
        shape: { "x-telo-ref": { kind: "Telo.Type", use: "schema" }, "x-telo-serializable": true },
        data: { "x-telo-fragment": "JsonSchema7", "x-telo-serializable": true },
        held: { "x-telo-ref": { kind: "Telo.Type", use: "dependency" }, "x-telo-serializable": true },
        named: { type: "string", "x-telo-serializable": true },
        typo: { "x-telo-ref": { kind: "Telo.Type", use: "schema" }, "x-telo-serializable": "yes" },
        sent: { "x-telo-ref": { kind: "Telo.Type", use: "schema" }, "x-telo-serializable": "multipart/form-data" },
      },
    });
    expect(problems.map((problem) => problem.pointer)).toEqual([
      "/properties/held",
      "/properties/named",
      "/properties/typo",
    ]);
    expect(problems[2]!.message).toBe(`'x-telo-serializable' takes only 'true' or 'multipart/form-data', not "yes".`);
  });
});
