import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "undeclared-listener", "telo.yaml");

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
});

describe("a port no listen endpoint reaches", () => {
  it("is refused at load once its socket is held, naming the entry and its env var", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { PORT: "0" } });
    kernels.push(kernel);
    const refused = await kernel.load(ENTRY).then(
      () => undefined,
      (error: unknown) => error as { code?: string; message?: string },
    );
    expect(refused?.code).toBe("ERR_PORT_LISTENER_UNDECLARED");
    expect(refused?.message).toContain("ports.http (PORT) is served from a socket a kernel holds");
    expect(refused?.message).not.toContain("EADDRINUSE");
  });

  it("counts a listener declared in a scope of a sequence written inline in a step", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { PORT: "0" } });
    kernels.push(kernel);
    await kernel.load(path.join(path.dirname(ENTRY), "inline-step.yaml"));
    expect(kernel.getResolvedPorts().map((port) => port.name)).toEqual(["http"]);
  });
});
