import { describe, expect, it } from "vitest";
import { isLoopbackAddress } from "../src/validate-port-binds.js";

describe("isLoopbackAddress", () => {
  it("reads localhost, 127.0.0.0/8, ::1 and IPv4-mapped loopback as loopback", () => {
    for (const address of ["localhost", "LOCALHOST", "127.0.0.1", "127.255.0.9", "::1", "[::1]", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "::ffff:7f00:1"]) {
      expect(isLoopbackAddress(address), address).toBe(true);
    }
  });

  it("reads every other address as not loopback", () => {
    for (const address of ["0.0.0.0", "::", "10.0.0.1", "128.0.0.1", "127.0.0.256", "::2", "::ffff:10.0.0.1", "example.com", "localhost.example", ""]) {
      expect(isLoopbackAddress(address), address).toBe(false);
    }
  });
});
