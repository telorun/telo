import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ControlPlane } from "../src/deploy/control-plane-client.js";
import { DeployError } from "../src/deploy/deploy-error.js";
import { stateTeloInMarker, type MarkerWrite } from "../src/deploy/deploy-flow.js";
import { chooseTelo, entryRequiresTelo, teloFlagProblem } from "../src/deploy/deploy-telo.js";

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

const choose = (requires: ReturnType<typeof entryRequiresTelo>, running = "0.140.0") =>
  chooseTelo({
    flag: undefined,
    marker: undefined,
    controlPlane: {} as ControlPlane,
    environment: undefined,
    app: undefined,
    running: { version: running } as never,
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

describe("--telo", () => {
  it("takes an exact release, or this build's own unreleased identity and no other", () => {
    for (const value of ["0.150.0", "0.150.0-rc.1", "0.142.0+unreleased"]) expect(teloFlagProblem(value, "0.142.0+unreleased")).toBeUndefined();
    expect(teloFlagProblem("0.141.0+unreleased", "0.142.0+unreleased")).toMatch(/or this build's own 0\.142\.0\+unreleased\.$/);
    expect(teloFlagProblem("0.142.0+unreleased", "0.142.0")).toBe("--telo '0.142.0+unreleased' is no exact telo release; write one such as 0.150.0, or 0.150.0-rc.1.");
  });

  it("is named with this build's identity where an unreleased build has nothing naming the telo", async () => {
    const error = await choose(undefined, "0.142.0+unreleased").catch((e: unknown) => e);
    expect((error as DeployError).code).toBe("ERR_DEPLOY_TELO_UNRELEASED");
    expect((error as DeployError).message).toContain("--telo 0.142.0+unreleased");
  });
});

describe("the telo a first deploy's marker states", () => {
  const planned = (): MarkerWrite => ({ file: "telo-workspace.yaml", text: "", edit: { deploy: { controlPlane: "https://deploy.acme.test" } } });

  it("is left out when the telo comes from an unreleased latest deployment", async () => {
    const chosen = await chooseTelo({
      flag: undefined,
      marker: undefined,
      controlPlane: { call: async () => ({ body: { runtime: { telo: "0.142.0+unreleased" } } }) } as unknown as ControlPlane,
      environment: { latestDeploymentId: "dep_1" } as never,
      app: undefined,
      running: { version: "0.142.0+unreleased" } as never,
      requires: undefined,
    });
    expect(chosen.version).toBe("0.142.0+unreleased");
    const marker = planned();
    stateTeloInMarker(marker, chosen.version);
    expect(marker.edit).toEqual({ deploy: { controlPlane: "https://deploy.acme.test" } });
    stateTeloInMarker(marker, "0.150.0");
    expect(marker.edit.telo).toBe("0.150.0");
  });
});
