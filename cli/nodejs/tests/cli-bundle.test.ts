import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error: a build script, which ships no types.
import { bundleCli } from "../scripts/cli-bundle.mjs";

let scratch: string;

beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-cli-bundle-")));
});

afterEach(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** What the script bundled from an entry holding `source` exports when loaded. */
async function load(source: string, published = false) {
  const directory = fs.mkdtempSync(path.join(scratch, "build-"));
  const entry = path.join(scratch, "entry.ts");
  fs.writeFileSync(entry, source);
  const { script } = await bundleCli({ entry, outfile: path.join(directory, "telo.cjs"), versions: { acme: "1.2.3" }, published });
  return createRequire(import.meta.url)(script);
}

/** What a program bundled from `greeting`'s source finds baked into it. */
async function baked(greeting: string, published = false): Promise<Record<string, string>> {
  const source = `export const greeting = ${JSON.stringify(greeting)};\nexport const versions = __TELO_BAKED_VERSIONS__;\n`;
  return (await load(source, published)).versions;
}

describe("the CLI's bundle", () => {
  it("tells two builds of different sources apart by the checkout it bakes, and two of one source not", async () => {
    const first = await baked("hello");

    expect(first).toEqual({ acme: "1.2.3", checkout: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await baked("hello")).toEqual(first);
    expect((await baked("good morning")).checkout).not.toBe(first.checkout);
  });

  it("bakes no checkout into a published build, whose version is its identity", async () => {
    expect(await baked("hello", true)).toEqual({ acme: "1.2.3" });
  });

  it("runs in strict mode, as the modules it inlines were written to", async () => {
    const bundle = await load("export function receiver(this: unknown) { return this; }\n");

    const { receiver } = bundle;
    expect(receiver()).toBeUndefined();
  });
});
