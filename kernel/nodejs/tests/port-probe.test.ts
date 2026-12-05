import type { ApplicationPortDeclaration } from "@telorun/analyzer";
import type { Logger } from "@telorun/sdk";
import * as net from "node:net";
import { describe, expect, it, vi } from "vitest";
import { isPortInUse } from "../src/port-probe.js";

const declaration = (transport: "tcp" | "udp"): ApplicationPortDeclaration => ({
  name: "web",
  description: "",
  env: "WEB_PORT",
  arg: null,
  protocol: "http",
  transport,
  exposure: "network",
});

describe("the busy-port probe", () => {
  it("answers true for a port in use and not known busy for any other refusal, logging that at debug naming the port", async () => {
    const debug = vi.fn();
    const log = { debug } as unknown as Logger;
    const holder = net.createServer();
    await new Promise<void>((resolve) => holder.listen(0, "0.0.0.0", resolve));
    try {
      const { port } = holder.address() as net.AddressInfo;
      expect(await isPortInUse(declaration("tcp"), port, log)).toBe(true);
      expect(debug).not.toHaveBeenCalled();
      // Out of range: the bind is refused for a reason other than the port being in use.
      expect(await isPortInUse(declaration("tcp"), 70000, log)).toBe(false);
      expect(debug).toHaveBeenCalledOnce();
      expect(debug.mock.calls[0]![0]).toContain("ports.web (tcp 70000)");
    } finally {
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  });
});
