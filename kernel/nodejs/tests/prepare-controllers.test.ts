import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";

import type { PayloadFile } from "../src/bundle/files-integrity.js";
import { ModuleArtifact } from "../src/bundle/module-artifact.js";
import { prepareControllers, type ControllerToPrepare } from "../src/controller-loaders/prepare-controllers.js";
import { InMemoryTransport } from "../src/transports/in-memory-transport.js";
import { TransportRegistry } from "../src/transports/transport-registry.js";

const PLATFORM = { os: "linux", arch: "amd64" } as const;

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-prepare-controllers-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

async function publishedModule(name: string, registry: InMemoryTransport): Promise<ControllerToPrepare> {
  const files: PayloadFile[] = [{ name: "nodejs/c.mjs", content: Buffer.from(`export const create = async () => ({ name: "${name}" });`) }];
  const layers = await registry.layerIndex([{ role: "controller", selector: { format: "js" }, files }]);
  const moduleName = name[0]!.toUpperCase() + name.slice(1);
  const { url } = await registry.publish(`memory-registry://acme/${name}`, {
    manifest: stringify({ kind: "Telo.Library", metadata: { name: moduleName, version: "1.0.0" }, layers }),
    layers: [{ role: "controller", selector: { format: "js" }, files }],
  });
  const moduleDir = path.join(dir, "modules", name);
  fs.mkdirSync(moduleDir, { recursive: true });
  return {
    purls: [
      "pkg:npm/@acme/legacy",
      "pkg:telo/local/js?path=./nodejs/c.mjs&os=windows",
      "pkg:telo/local/js?path=./nodejs/c.mjs",
    ],
    baseUri: pathToFileURL(path.join(moduleDir, "telo.yaml")).href,
    artifact: new ModuleArtifact({
      pinnedRef: url,
      layers,
      dir: moduleDir,
      transports: new TransportRegistry([registry]),
    }),
  };
}

describe("prepareControllers", () => {
  it("answers each controller in the order it was asked", async () => {
    const registry = new InMemoryTransport();
    const names = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
    const controllers = await Promise.all(names.map((name) => publishedModule(name, registry)));

    const prepared = await prepareControllers(controllers, { cacheRoot: path.join(dir, "cache"), platform: PLATFORM });

    expect(prepared).toEqual(
      names.map(() => ({
        ready: ["pkg:telo/local/js?path=./nodejs/c.mjs"],
        reasons: [{ purl: "pkg:telo/local/js?path=./nodejs/c.mjs&os=windows", reason: expect.stringContaining("does not match this host") }],
      })),
    );
    for (const [i, name] of names.entries()) {
      const tree = await controllers[i]!.artifact!.materializeController({ format: "js" });
      expect(tree?.transferred).toBe(false);
      expect(fs.readFileSync(path.join(tree!.layer.dir, "nodejs/c.mjs"), "utf8")).toContain(`"${name}"`);
    }
  });
});
