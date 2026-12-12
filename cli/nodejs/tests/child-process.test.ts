import { describe, expect, it } from "vitest";
import { cliChildCommand } from "../src/child-process.js";

describe("cliChildCommand", () => {
  it("restarts the node runtime with its flags and entry script, minus the inspector's", () => {
    const command = cliChildCommand(
      "/usr/bin/node",
      ["--enable-source-maps", "--inspect-brk=0.0.0.0:9229", "--inspect", "9230", "--debug-port=1", "--max-old-space-size=512"],
      "/opt/telo/bin/telo.mjs",
      false,
    );
    expect(command).toEqual({
      command: "/usr/bin/node",
      args: ["--enable-source-maps", "--max-old-space-size=512", "/opt/telo/bin/telo.mjs"],
    });
  });

  it("is the executable alone for a single-file executable", () => {
    expect(cliChildCommand("/opt/app/greeter", ["--inspect"], "/ignored", true)).toEqual({
      command: "/opt/app/greeter",
      args: [],
    });
  });
});
