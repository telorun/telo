import type { ViewModel } from "@telorun/editor-protocol";
import { describe, expect, it } from "vitest";
import type { ParsedManifest } from "../../../model";
import type { ViewModelStatus } from "../../../language/view-model-store";
import { readApplicationPorts } from "./application-ports";

const SHOP = "/ws/shop/telo.yaml";
const CLI = "/ws/cli/telo.yaml";

function application(filePath: string): ParsedManifest {
  return { filePath, kind: "Application", metadata: { name: filePath.split("/")[2]! }, targets: [], imports: [], resources: [] };
}

/** A model whose only member read here is the Application's contract. */
const SHOP_READY: ViewModelStatus = {
  state: "ready",
  model: {
    applicationContract: {
      variables: [],
      secrets: [],
      dimensions: [],
      ports: [{ name: "web", env: "WEB_PORT", default: 8080, arg: null, protocol: "http", transport: "tcp", exposure: "network" }],
    },
  } as unknown as ViewModel,
};

const env = async () => ({ WEB_PORT: "9090" });

describe("the app set's ports", () => {
  it("are not read while an engine has not analysed an Application yet, and are read once it has", async () => {
    const statuses = new Map<string, ViewModelStatus>([
      [SHOP, { state: "absent" }],
      [CLI, { state: "ready", model: { applicationContract: null } as unknown as ViewModel }],
    ]);
    const source = { statusOf: (path: string) => statuses.get(path), envOf: env };

    expect(await readApplicationPorts([application(SHOP), application(CLI)], source)).toEqual({ state: "waiting" });

    statuses.set(SHOP, SHOP_READY);
    expect(await readApplicationPorts([application(SHOP), application(CLI)], source)).toEqual({
      state: "read",
      ports: new Map([
        [SHOP, [{ port: 9090, env: "WEB_PORT", protocol: "http", transport: "tcp", exposure: "network" }]],
        [CLI, []],
      ]),
      problems: [],
    });
  });

  it("leave an Application no engine can read without ports, saying why", async () => {
    const source = {
      statusOf: (path: string): ViewModelStatus => (path === SHOP ? { state: "failed", error: "the engine exited" } : SHOP_READY),
      envOf: env,
    };

    expect(await readApplicationPorts([application(SHOP)], source)).toEqual({
      state: "read",
      ports: new Map([[SHOP, []]]),
      problems: [`Couldn't read the ports of ${SHOP}: the engine exited`],
    });
  });
});
