import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.resolve(here, "__fixtures__/templated-mount-register/telo.yaml");

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
});

describe("a templated mount's register()", () => {
  it("refuses a mount: target whose controller has no register()", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    kernels.push(kernel);
    await kernel.load(ENTRY);
    await kernel.boot();
    await expect(kernel.invoke({ kind: "TemplatedMountRegister.Holder", name: "holder" }, {})).rejects.toMatchObject({
      code: "ERR_EXECUTION_FAILED",
      cause: expect.objectContaining({ code: "ERR_REFERENCE_KIND_MISMATCH" }),
    });
  }, 60_000);
});
