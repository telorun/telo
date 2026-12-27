import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOOP_LOGGER } from "@telorun/sdk";
import { SchemaValidationError, SchemaValidator } from "../src/schema-validator.js";

/** A hang guard, no expectation of speed. */
vi.setConfig({ testTimeout: 120_000 });

const END = { type: "object", properties: { size: { type: "integer" } } };

let workdir: string;
beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-validator-references-"));
});
afterEach(async () => {
  await fs.rm(workdir, { recursive: true, force: true });
});

/** What the kernel adds to the compile order (`schema-reference-compile.ts`, whose tests cover
 *  the forms of a link): its cache on disk, and its own door to a named shape. */
describe("the kernel's validator over references", () => {
  // Through a property, so every link is a function the writer to disk recurses into.
  it("judges a value through a chain of 10,000 links with a cache directory set, saying once that it is not kept there", async () => {
    const $defs = Object.fromEntries(
      Array.from({ length: 10_000 }, (_, i) => [
        `N${i}`,
        i === 9_999 ? END : { type: "object", properties: { next: { $ref: `#/$defs/N${i + 1}` } } },
      ]),
    );
    const validator = new SchemaValidator();
    validator.setCacheDir(workdir);
    const warnings: string[] = [];
    validator.setLogger({ ...NOOP_LOGGER, warn: (message: string) => void warnings.push(message) });
    const compiled = validator.compile({ type: "object", properties: { held: { $ref: "#/$defs/N0" } }, $defs });
    const findings = (() => {
      try {
        compiled.validate({ held: { next: { next: 1 } } });
      } catch (error) {
        if (error instanceof SchemaValidationError) return error.findings;
        throw error;
      }
      return [];
    })();
    expect(findings.map(({ instancePath, message }) => [instancePath, message])).toEqual([["/held/next/next", "must be object"]]);
    expect(warnings).toEqual(["validator cache write failed"]);
    expect(await fs.readdir(workdir)).toEqual([]);
  });

  it("judges a value through 1,000 named shapes, each a bare link to the next", () => {
    const shapes = new SchemaValidator();
    for (let i = 0; i < 1_000; i++) shapes.addSchema(`telo:Acme/N${i}`, i === 999 ? END : { $ref: `telo:Acme/N${i + 1}` });
    const held = shapes.compile({ type: "object", properties: { held: { $ref: "telo:Acme/N0" } } });
    expect([held.isValid({ held: { size: 1 } }), held.isValid({ held: { size: "x" } })]).toEqual([true, false]);
  });
});
