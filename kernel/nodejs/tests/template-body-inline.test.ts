import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.resolve(here, "__fixtures__/template-body-inline/telo.yaml");

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
});

const ROW = { row: { time: "09:00", size: 3n } };

async function booted(): Promise<Kernel> {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  kernels.push(kernel);
  await kernel.load(ENTRY);
  await kernel.boot();
  return kernel;
}

describe("a declaration a kind writes inline, at a slot reading its declaration", () => {
  it("is evaluated in a body by its own kind's rules as one named by reference, a repeat's and a choice's included, and a shape stays where it is written", async () => {
    const kernel = await booted();
    expect(await kernel.invoke({ kind: "TemplateBodyInline.Card", name: "card" }, ROW)).toEqual({
      model: "Telo.JsonSchema",
      layers: [
        { label: "named", at: "row.time", size: 3 },
        { label: "inline", at: "row.time", size: 4 },
        { label: "first", at: "row.time", size: 5 },
        { label: "second", at: "row.time", size: 5 },
        { label: "wide", at: "row.time", size: 30 },
      ],
    });
  }, 60_000);

  it("is evaluated in a mapping by its own kind's rules, one for each resource of the kind", async () => {
    const kernel = await booted();
    for (const name of ["left", "right"]) {
      expect(await kernel.invoke({ kind: "TemplateBodyInline.Poster", name }, ROW)).toEqual({
        model: "Telo.JsonSchema",
        layers: [{ label: `${name}!`, at: "row.time", size: 4 }],
      });
    }
  }, 60_000);
});
