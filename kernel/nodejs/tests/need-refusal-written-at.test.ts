import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RuntimeError } from "@telorun/sdk";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

const FIXTURE = join(fileURLToPath(new URL("../../../tests/__fixtures__/needs/agreement/duplicate", import.meta.url)));

describe("a need refusal re-reported at an import", () => {
  it("keeps where the library writes the finding as the runtime diagnostic's written place", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()] });
    const error = await kernel
      .load(join(FIXTURE, "telo.yaml"), { analyzeOnly: true })
      .then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(RuntimeError);
    const diagnostic = (error as RuntimeError).diagnostics?.find((d) => d.code === "ERR_NEED_DUPLICATE");
    expect(diagnostic?.origin?.writtenAt).toEqual({
      filePath: expect.stringMatching(/duplicate\/lib\/telo\.yaml$/),
      path: "needs.second",
      resource: { kind: "Telo.Library", name: "NeedDuplicate" },
    });
  });
});
