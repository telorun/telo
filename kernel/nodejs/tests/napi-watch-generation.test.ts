import { promises as fs } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const manifest = (other: string) => `kind: Telo.Application
metadata: { name: Native }
---
kind: Telo.Definition
metadata: { name: Seer }
extends: Telo.Operation
controllers: ["pkg:cargo/napi-echo?local_path=../napi-echo#seer"]
schema: { type: object, additionalProperties: false }
---
kind: Self.Seer
metadata: { name: seer }
---
kind: Telo.Value
metadata: { name: other }
value: ${other}
`;

describe("a native controller under a watch run", () => {
  let dir: string;
  let kernel: Kernel | undefined;

  afterEach(async () => {
    await kernel?.teardown();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("reads no watch generation from its context, before and after a reconcile", async () => {
    // Beside the crate, which a relative path cannot reach from a temporary directory on another drive.
    dir = await fs.mkdtemp(path.join(here, "telo-native-generation-"));
    const file = path.join(dir, "telo.yaml");
    await fs.writeFile(file, manifest("a"));
    kernel = new Kernel({ sources: [new LocalFileSource()], env: { ...process.env } as never, watchGeneration: "g1" });
    await kernel.load(file);
    await kernel.boot();
    const seer = { kind: "Self.Seer", name: "seer" };
    expect(await kernel.invoke(seer, {})).toBeNull();

    await fs.writeFile(file, manifest("b"));
    const outcome = await kernel.reconcile({ watchGeneration: "g2" });

    expect(JSON.stringify(outcome.reinitialized)).not.toContain("seer");
    expect(await kernel.invoke(seer, {})).toBeNull();
  }, 600_000);
});
