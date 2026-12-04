import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, "__fixtures__/zone-enlistment-app/telo.yaml");

let kernel: Kernel | undefined;

async function invoke(name: string): Promise<Record<string, any>> {
  kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  await kernel.load(APP);
  await kernel.boot();
  return (await kernel.invoke(`Acme.Change.${name}`, {})) as Record<string, any>;
}

afterEach(async () => {
  await kernel?.teardown();
  kernel = undefined;
});

describe("zone enlistment", () => {
  it("keys a zone on what the key's kind enlists, and a kindless requirement matches it there", async () => {
    const result = await invoke("onStore");
    const entry = { zone: "Acme.Change", provider: "onStore", keys: ["store", "db"] };
    expect(result).toEqual({ zones: [entry], written: entry });
  });

  it("keys a zone on nothing beyond its key when the key's kind enlists nothing", async () => {
    expect(await invoke("onPlain")).toEqual({ zones: [] });
  });

  it("follows enlistment transitively, breadth-first", async () => {
    expect(await invoke("onLedger")).toEqual({
      zones: [{ zone: "Acme.Change", provider: "onLedger", keys: ["ledger", "store", "db"] }],
    });
  });

  it("ends an enlistment cycle", async () => {
    expect(await invoke("onLoop")).toEqual({
      zones: [{ zone: "Acme.Change", provider: "onLoop", keys: ["loopA", "loopB"] }],
    });
  });
});
