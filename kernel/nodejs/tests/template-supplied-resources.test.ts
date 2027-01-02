import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/** A library's template deciding its pages on a resource its importer supplied.
 *  Each page reads a contract off its declaration of record as it initializes,
 *  which fails for a page the load's analysis holds no record of. */

const APPS = fileURLToPath(new URL("../../../tests/__fixtures__/supplied-declarations/apps", import.meta.url));

let kernel: Kernel;
afterEach(() => kernel.teardown());

/** The titles of the pages `app` runs, in order. */
async function pages(app: string, env: Record<string, string> = {}): Promise<string[]> {
  kernel = new Kernel({ sources: [new LocalFileSource()], env });
  const titles: string[] = [];
  kernel.on("*.Served", (event) => void titles.push((event.payload as { title: string }).title));
  await kernel.load(resolve(APPS, app));
  await kernel.boot();
  await kernel.runTargets();
  return titles;
}

describe("a page a supplied resource decides", () => {
  it("has its record, through one library and two", async () => {
    expect(await pages("handed.yaml")).toEqual(["sign-in", "forgot-password"]);
    await kernel.teardown();
    expect(await pages("forwarded.yaml")).toEqual(["sign-in", "forgot-password"]);
  });

  it("is decided for each import of the library by what that import supplies", async () => {
    expect(await pages("two-realms.yaml")).toEqual(["sign-in", "forgot-password", "sign-in"]);
  });

  it("reads a computed value in the module that wrote it", async () => {
    expect(await pages("computed.yaml", { MODE: "open" })).toEqual(["open"]);
  });

  it("is decided by a need its application's realm reads, and by its own library's need for each import", async () => {
    expect(await pages("needed.yaml", { TELO_NEED_PLACE__URL: "https://shop.acme.example" })).toEqual(["open", "here", "nowhere"]);
    await kernel.teardown();
    expect(await pages("needed.yaml")).toEqual(["closed", "nowhere", "nowhere"]);
  });

  it("is decided by whether a secret is there, however that is asked", async () => {
    expect(await pages("secret.yaml", { TOKEN: "abc" })).toEqual(["has", "in"]);
  });
});

describe("a screen a router of its library holds", () => {
  it("runs the pages its API decides, and a screen placed alone its own", async () => {
    expect(await pages("nested.yaml")).toEqual(["roles", "forgot-password", "no-roles"]);
  });

  it("decides on an API its importer supplies, through one library and two", async () => {
    expect(await pages("nested-handed.yaml")).toEqual(["roles", "forgot-password", "roles", "forgot-password"]);
  });

  it("decides on each API a repeat hands it, and on one the library's own body names", async () => {
    expect(await pages("nested-list.yaml")).toEqual(["roles", "forgot-password", "no-roles", "roles"]);
  });
});
