// Which diffs reach the macOS / Windows core job, and what a twinned component's shared files select. Run: node --test scripts/tests/*.test.mjs

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selectCoreTests, selectMemoryChecks, selectPackageTests } from "../select-package-tests.mjs";

const pkg = (name, dir, dependsOn = []) => ({ name, dir, scripts: {}, dependsOn });
const packages = [
  pkg("@telorun/analyzer", "analyzer/nodejs"),
  pkg("@telorun/kernel", "kernel/nodejs", ["@telorun/analyzer"]),
  pkg("@telorun/cli", "cli/nodejs", ["@telorun/kernel"]),
  pkg("@telorun/hub-web", "apps/hub-web"),
];

describe("core test selection", () => {
  it("runs the core packages for a kernel change", () => {
    const core = selectCoreTests(["kernel/nodejs/src/kernel.ts"], packages);
    assert.equal(core.mode, "full");
    assert.deepEqual(core.testArgs, [
      "--filter", "@telorun/analyzer", "--filter", "@telorun/kernel", "--filter", "@telorun/cli",
    ]);
  });

  it("runs nothing for a docs change", () => {
    assert.equal(selectCoreTests(["docs/guides/logging.md", ".changes/pending/a.yaml"], packages).mode, "none");
  });

  it("runs nothing for a package outside the core and not under it", () => {
    assert.equal(selectCoreTests(["apps/hub-web/src/app.tsx"], packages).mode, "none");
  });

  it("runs the core packages when a changed package is one they depend on", () => {
    const withDep = [...packages, pkg("@telorun/glob", "packages/glob")];
    withDep[0].dependsOn.push("@telorun/glob");
    assert.equal(selectCoreTests(["packages/glob/src/index.ts"], withDep).mode, "full");
  });

  it("fails open on a file no package owns", () => {
    assert.equal(selectCoreTests(["scripts/something.mjs"], packages).mode, "full");
  });
});

describe("package test selection", () => {
  const twinned = [...packages, pkg("@telorun/release-signature", "packages/release-signature/nodejs")];

  it("runs a twinned component's Node package and cargo for a file both halves read", () => {
    for (const file of ["conformance/vectors.json", "release-roots.json", "release-keys.dsse.json"]) {
      const selected = selectPackageTests([`packages/release-signature/${file}`], twinned);
      assert.deepEqual([selected.packages, selected.rust], [["@telorun/release-signature"], true], file);
    }
    assert.equal(selectPackageTests(["packages/release-signature/nodejs/src/dsse.ts"], twinned).rust, false);
  });
});

describe("memory check selection", () => {
  const memory = (changed) => selectMemoryChecks(changed, selectCoreTests(changed, packages));

  it("runs when the CLI is reached", () => {
    assert.equal(memory(["kernel/nodejs/src/kernel.ts"]), true);
  });

  it("runs for a change to what the checks start or to the checks", () => {
    for (const file of ["examples/hello-api/telo.yaml", "examples/todo-app/tests/a.yaml", "benchmarks/lead-intake/telo/telo.yaml", "benchmarks/memory/ceilings.json"]) {
      assert.equal(memory([file]), true, file);
    }
  });

  it("skips a change that reaches neither", () => {
    assert.equal(memory(["apps/hub-web/src/app.tsx", "docs/guides/logging.md"]), false);
  });
});
