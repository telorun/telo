import { describe, expect, it } from "vitest";

import type { K8sRunnerConfig } from "../../config.js";
import { buildSessionService } from "./session-service.js";

const config = { sessionNamespace: "sessions", managedByLabel: "telo-k8s-runner" } as K8sRunnerConfig;

describe("buildSessionService", () => {
  it("carries each network port by its transport and no local port", () => {
    const service = buildSessionService(config, "s1", "pod", "uid", [
      { port: 8080, protocol: "http", transport: "tcp", exposure: "network" },
      { port: 5353, protocol: "dns", transport: "udp", exposure: "network" },
      { port: 9090, protocol: "http", transport: "tcp", exposure: "local" },
    ]);
    expect(service.spec?.ports?.map((p) => [p.port, p.protocol])).toEqual([
      [8080, "TCP"],
      [5353, "UDP"],
    ]);
  });
});
