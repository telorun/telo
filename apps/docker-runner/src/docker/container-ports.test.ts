import { describe, expect, it } from "vitest";

import { appContainer, type SessionContainerArgs } from "./container-spec.js";

const ARGS: SessionContainerArgs = { sessionId: "s1", bundleVolume: "vol", childNetwork: "net", user: { uid: 2000, gid: 2000 } };

describe("an app container's ports", () => {
  it("exposes and publishes each network port by its transport and never a local one", () => {
    const opts = appContainer(ARGS, {
      app: {
        name: "web",
        entryRelativePath: "telo.yaml",
        ports: [
          { port: 3000, protocol: "http", transport: "tcp", exposure: "network" },
          { port: 5353, protocol: "dns", transport: "udp", exposure: "network" },
          { port: 9090, protocol: "http", transport: "tcp", exposure: "local" },
        ],
      },
      index: 0,
      image: "telorun/node:0-slim",
      token: "token",
      supervisor: { build: "b", subpath: ".supervisor/b" },
      ownsSessionAlias: true,
    });
    expect(Object.keys(opts.ExposedPorts ?? {})).toEqual(["3000/tcp", "5353/udp"]);
    expect(Object.keys(opts.HostConfig.PortBindings ?? {})).toEqual(["3000/tcp", "5353/udp"]);
  });
});
