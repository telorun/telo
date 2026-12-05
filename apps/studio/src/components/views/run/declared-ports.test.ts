import type { ApplicationContract } from "@telorun/editor-protocol";
import { describe, expect, it } from "vitest";
import { declaredPortEntries, resolveDeclaredPorts } from "./declared-ports";
import { legacySessionPort } from "./frozen-application-read";

const port = { description: "", required: false, arg: null };
const contract: ApplicationContract = {
  variables: [],
  secrets: [],
  ports: [
    { ...port, name: "http", env: "PORT", default: 8080, protocol: "http", transport: "tcp", exposure: "network" },
    { ...port, name: "dns", env: "DNS_PORT", protocol: "dns", transport: "udp", exposure: "local" },
    { ...port, name: "legacy", env: "", default: 80, protocol: "", transport: "tcp", exposure: "network" },
  ],
  dimensions: [],
};
const entries = declaredPortEntries(contract);

describe("declaredPortEntries", () => {
  it("carries each port's protocol, transport and exposure, skipping one bound to no env var", () => {
    expect(entries).toEqual([
      { name: "http", envVar: "PORT", protocol: "http", transport: "tcp", exposure: "network", defaultText: "8080" },
      { name: "dns", envVar: "DNS_PORT", protocol: "dns", transport: "udp", exposure: "local", defaultText: undefined },
    ]);
  });
});

describe("resolveDeclaredPorts", () => {
  it("sends { port, protocol, transport, exposure }, the env value over the default", () => {
    expect(resolveDeclaredPorts(entries, { PORT: "9090", DNS_PORT: "5353" })).toEqual([
      { port: 9090, protocol: "http", transport: "tcp", exposure: "network" },
      { port: 5353, protocol: "dns", transport: "udp", exposure: "local" },
    ]);
  });

  it("falls back to the declared default and drops a port with neither", () => {
    expect(resolveDeclaredPorts(entries, {})).toEqual([
      { port: 8080, protocol: "http", transport: "tcp", exposure: "network" },
    ]);
  });

  it("drops out-of-range or non-integer values", () => {
    expect(resolveDeclaredPorts(entries, { PORT: "70000", DNS_PORT: "abc" })).toEqual([]);
  });

  it("sends an entry without a transport as the old payload", () => {
    expect(resolveDeclaredPorts([{ name: "h", envVar: "P", protocol: "udp", defaultText: "53" }], {})).toEqual([
      legacySessionPort(53, "udp"),
    ]);
    expect(Object.keys(legacySessionPort(53, "udp"))).toEqual(["port", "protocol"]);
  });
});
