import * as path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A templated instance an imported library declares repeats over a value its
 * body reaches past references: the library's own declarations, a resource
 * input its importer supplies, and one supplied from another library.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "__fixtures__/template-forward/library-repeat/telo.yaml");

describe("a repeat past references in an imported library", () => {
  it("expands one member per item at boot, through one reference and two, borrowed or not", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    await kernel.load(fixture);
    await kernel.boot();
    try {
      const result = (await kernel.invoke("Telo.Sequence.collect", {})) as Record<string, Record<string, { result: unknown }>>;
      const stack = { load: { result: "CPU" }, space: { result: "Disk" } };
      const borrowed = { who: { result: "User" } };
      expect(result).toEqual({
        stackApi: stack,
        stackBoard: stack,
        borrowingApi: borrowed,
        borrowingBoard: borrowed,
        openApi: stack,
        openBoard: stack,
      });
    } finally {
      await kernel.teardown();
    }
  });
});
