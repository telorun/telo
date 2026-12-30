import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { manifestTextOf } from "../src/sources/manifest-text.js";

/** `analyzer/manifest-text-conformance/`: bytes, and the text they decode to or the
 *  refusal every source raises for them. */
const { location, vectors } = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../manifest-text-conformance/vectors.json", import.meta.url)), "utf8"),
) as {
  location: string;
  vectors: Array<{ id: string; bytes: string; text?: string; problem?: string; sentence?: string }>;
};

function read(bytes: Uint8Array): { text?: string; problem?: string; sentence?: string } {
  try {
    return { text: manifestTextOf(bytes, location) };
  } catch (error) {
    const { textProblem, message } = error as { textProblem?: { problem: string }; message: string };
    return { problem: textProblem?.problem, sentence: message };
  }
}

describe("manifest text conformance", () => {
  for (const { id, bytes, ...expected } of vectors) {
    it(id, () => {
      expect(read(Buffer.from(bytes, "hex"))).toEqual(expected);
    });
  }
});
