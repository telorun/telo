import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { loadWorkspace } from "../src/release/workspace.js";

let root: string;
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a workspace's hubs", () => {
  it("answers each module's hubs and registerOnPublish, the nearer list replacing the outer one", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "telo-hub-workspace-"));
    for (const name of ["orders", "billing", "reports"]) {
      fs.mkdirSync(path.join(root, "modules", name), { recursive: true });
      fs.writeFileSync(
        path.join(root, "modules", name, "telo.yaml"),
        `kind: Telo.Library\nmetadata: { name: ${name[0]!.toUpperCase()}${name.slice(1)}, version: 1.0.0 }\n`,
      );
    }
    const marker = (defaults: string) =>
      fs.writeFileSync(
        path.join(root, "telo-workspace.yaml"),
        `release:\n  ecosystems:\n    telo: ${defaults}\n  units:\n    - { path: modules/*, ecosystem: telo }\n` +
          `    - { path: modules/billing, ecosystem: { telo: { ".": { hubs: [] } } } }\n` +
          `    - { path: modules/reports, ecosystem: { telo: { ".": { hubs: ["https://hub.acme.test/"], registerOnPublish: false } } } }\n`,
      );
    const answers = () =>
      Object.fromEntries(
        loadWorkspace(root).modules.map((module) => [module.key, [module.settings.hubs, module.settings.registerOnPublish]]),
      );

    marker("{ hubs: [https://telo.sh], registerOnPublish: true }");
    expect(answers()).toEqual({
      "modules/orders": [["https://telo.sh"], true],
      "modules/billing": [[], true],
      "modules/reports": [["https://hub.acme.test"], false],
    });

    marker("{}");
    expect(answers()["modules/orders"]).toEqual([undefined, false]);
  });
});
