import * as path from "node:path";
import { describe, expect, it } from "vitest";

import { inTree, withinTree } from "../src/deploy/deploy-contract.js";
import type { JsonDiagnostic } from "../src/logger.js";

const diagnostic = (file: string): JsonDiagnostic => ({ file, line: 7, column: 3, severity: "error", message: "m" });

describe("a deploy document's diagnostic locations", () => {
  const root = path.resolve("/work/tree");
  const entry = path.join(root, "app", "telo.yaml");

  it("are `/`-separated paths below the tree, and a place outside it is the entry's", () => {
    const placed = inTree(
      [
        diagnostic(path.join(root, "app", "lib", "telo.yaml")),
        diagnostic(path.resolve("/elsewhere/telo.yaml")),
        diagnostic("telorun/http@1.0.0 telo.yaml:3://x"),
      ],
      root,
      entry,
    );
    expect(placed.map(({ file, line, column }) => [file, line, column])).toEqual([
      ["app/lib/telo.yaml", 7, 3],
      ["app/telo.yaml", 1, 1],
      ["app/telo.yaml", 1, 1],
    ]);
  });
});

describe("a prepared closure's diagnostic locations", () => {
  const app = path.resolve("/work/tree/app");

  it("are paths below the app, and a place outside it, or a pinned reference, is dropped with its message kept", () => {
    const placed = withinTree(
      [
        diagnostic(path.join(app, "lib", "telo.yaml")),
        diagnostic("oci://acme/app@1.0.0#sha256:abc"),
        diagnostic(path.join(app, "..", "cache", "telo.yaml")),
        diagnostic("../up/telo.yaml"),
      ],
      app,
    );
    expect(placed).toEqual([
      { file: "lib/telo.yaml", line: 7, column: 3, severity: "error", message: "m" },
      { severity: "error", message: "m" },
      { severity: "error", message: "m" },
      { severity: "error", message: "m" },
    ]);
  });
});
