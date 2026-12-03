import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ControlPlane } from "../src/deploy/control-plane-client.js";
import { DeployError } from "../src/deploy/deploy-error.js";
import { chooseTelo, entryRequiresTelo } from "../src/deploy/deploy-telo.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function manifest(requires: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-telo-"));
  directories.push(directory);
  const file = path.join(directory, "telo.yaml");
  fs.writeFileSync(file, `kind: Telo.Application\nmetadata:\n  name: Acme\nrequires:\n  telo: "${requires}"\n`);
  return file;
}

const choose = (requires: ReturnType<typeof entryRequiresTelo>) =>
  chooseTelo({
    flag: undefined,
    marker: undefined,
    controlPlane: {} as ControlPlane,
    environment: undefined,
    app: undefined,
    running: { version: "0.140.0" } as never,
    requires,
  });

describe("chooseTelo falling back to this telo", () => {
  it("refuses when the entry's requires.telo does not admit this telo", async () => {
    const error = await choose(entryRequiresTelo(manifest(">=0.150.0"))).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeployError);
    expect((error as DeployError).code).toBe("ERR_DEPLOY_TELO_NOT_ADMITTED");
    expect((error as DeployError).message).toContain(">=0.150.0");
    expect((error as DeployError).message).toContain("--telo");
  });

  it("uses this telo when requires.telo admits it", async () => {
    expect(await choose(entryRequiresTelo(manifest(">=0.100.0")))).toEqual({ version: "0.140.0", source: "this telo" });
  });
});
