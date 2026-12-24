import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A library input left to its default, holding a relative host path wherever the
 * default was written: the import is refused, since only an application's own
 * default is resolved against a directory. `telo check` reports each at the
 * library or the shape writing it.
 */

const PATH = "type: string, x-telo-type: Telo.HostPath";
const SITE = `---\nkind: Telo.JsonSchema\nmetadata: { name: Site }\nschema: { type: object, properties: { p: { ${PATH}, default: ./x } } }\n`;

let workdir: string;

beforeEach(async () => {
  workdir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-import-host-path-default-")));
});

afterEach(async () => {
  await fs.rm(workdir, { recursive: true, force: true });
});

/** Why an application importing `library` with nothing supplied does not boot. */
async function refusalOf(library: string): Promise<string | undefined> {
  const files = {
    "app/telo.yaml": "kind: Telo.Application\nmetadata: { name: App, version: 1.0.0 }\nimports: { Lib: ../lib }\n",
    "lib/telo.yaml": library,
    "shapes/telo.yaml": `kind: Telo.Library\nmetadata: { name: AcmeShapes, version: 1.0.0 }\nexports: { resources: [Site] }\n${SITE}`,
  };
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(workdir, name)), { recursive: true });
    await fs.writeFile(path.join(workdir, name), text);
  }
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  try {
    await kernel.load(path.join(workdir, "app", "telo.yaml"));
    await kernel.start();
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

const library = (variable: string, imports = "", body = "") =>
  `kind: Telo.Library\nmetadata: { name: AcmeLib, version: 1.0.0 }\n${imports}variables:\n  a: ${variable}\n${body}`;

it.each([
  ["a shape of the library", library(`{ $ref: "telo://Self/Site", default: {} }`, "", SITE)],
  ["another library's shape", library(`{ $ref: "telo://Shapes/Site", default: {} }`, "imports: { Shapes: ../shapes }\n")],
  ["the input's own default", library(`{ type: object, properties: { p: { ${PATH} } }, default: { p: ./x } }`)],
])("refuses an import whose input is left to a relative host path written in %s", async (_, text) => {
  expect(await refusalOf(text)).toContain("variables.a.p fails the library's declaration ('x-telo-type'): must be an absolute Telo.HostPath");
});
