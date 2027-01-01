import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/** A template body's choices over its module's inputs and needs, decided by
 *  what the environment holds when the instance is created. */
const AGREEMENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../tests/__fixtures__/check-run-agreement",
);

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
});

async function answer(fixture: string, target: { kind: string; name: string }, env: Record<string, string>): Promise<unknown> {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env });
  kernels.push(kernel);
  await kernel.load(path.join(AGREEMENT, fixture));
  await kernel.boot();
  return kernel.invoke(target, {});
}

describe("a template body's choice", () => {
  it("takes the branch of a need's scheme", async () => {
    const env = { TELO_NEED_LIB__DB__URL: "sqlite://host/db" };
    expect(await answer("needs-root/body-scheme/telo.yaml", { kind: "Lib.Dialect", name: "dialect" }, env)).toBe("SQLite");
  }, 60_000);

  it.each([
    ["present", { TELO_NEED_OPTIONAL__DB__URL: "postgres://host/db" }, { server: "one", local: "none" }],
    ["absent", {}, { server: "none", local: "every" }],
  ])("tests an optional need's presence beside its scheme: %s", async (state, optional, expected) => {
    const env = { TELO_NEED_LIB__DB__URL: "sqlite://host/db", ...optional };
    expect(await answer("needs-root/body-scheme/telo.yaml", { kind: "Optional.Report", name: "report" }, env)).toEqual(expected);
  }, 60_000);

  it("takes the branch of a secret that is set, its module's own or forwarded to it", async () => {
    expect(await answer("body-secret-presence/telo.yaml", { kind: "Telo.Sequence", name: "modes" }, { TOKEN: "t0ken" })).toEqual({
      own: "signed",
      forwarded: "signed",
    });
  }, 60_000);
});
