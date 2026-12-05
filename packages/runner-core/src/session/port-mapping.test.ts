import { describe, expect, it } from "vitest";

import { readStoredApps } from "../session-store/session-store.js";
import { endpointMapping, isExposedTcp, readPortMapping } from "./port-mapping.js";

describe("readPortMapping", () => {
  it("reads a mapping without transport as the old meaning: tcp is http, exposure is network", () => {
    expect(readPortMapping({ port: 80, protocol: "tcp" })).toEqual({
      port: 80,
      protocol: "http",
      transport: "tcp",
      exposure: "network",
    });
    expect(readPortMapping({ port: 53, protocol: "udp" })).toMatchObject({ transport: "udp", exposure: "network" });
  });

  it("keeps a current mapping as written", () => {
    const mapping = { port: 1883, protocol: "mqtt", transport: "tcp", exposure: "local" } as const;
    expect(readPortMapping(mapping)).toEqual(mapping);
  });

  it("exposes only a tcp port with network exposure", () => {
    const of = (transport: "tcp" | "udp", exposure: "network" | "local") => isExposedTcp({ transport, exposure });
    expect([of("tcp", "network"), of("udp", "network"), of("tcp", "local")]).toEqual([true, false, false]);
  });
});

describe("endpointMapping", () => {
  const endpoint = { host: "h", port: 1883, protocol: "tcp" } as const;

  it("takes the application protocol and exposure from the declared mapping", () => {
    const declared = [{ port: 1883, protocol: "mqtt", transport: "tcp", exposure: "local" }] as const;
    expect(endpointMapping(endpoint, declared)).toEqual(declared[0]);
  });

  it("reads an undeclared endpoint by its bare transport", () => {
    expect(endpointMapping(endpoint, [])).toEqual({
      port: 1883,
      protocol: "http",
      transport: "tcp",
      exposure: "network",
    });
  });
});

describe("readStoredApps", () => {
  it("reads a stored port of the old shape with the old meaning", () => {
    const stored = [{ name: "web", entryRelativePath: "telo.yaml", ports: [{ port: 80, protocol: "tcp" }] }];
    expect(readStoredApps(stored as never)[0]!.ports).toEqual([
      { port: 80, protocol: "http", transport: "tcp", exposure: "network" },
    ]);
  });
});
