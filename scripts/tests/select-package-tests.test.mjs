// Which diffs reach the macOS / Windows core job, and what a twinned component's shared files select. Run: node --test scripts/tests/*.test.mjs

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selectCoreTests, selectPackageTests } from "../select-package-tests.mjs";

const pkg = (name, dir, dependsOn = []) => ({ name, dir, scripts: {}, dependsOn });
const packages = [
  pkg("@telorun/analyzer", "analyzer/nodejs"),
  pkg("@telorun/kernel", "kernel/nodejs", ["@telorun/analyzer"]),
  pkg("@telorun/cli", "cli/nodejs", ["@telorun/kernel"]),
  pkg("@telorun/studio", "apps/studio"),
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
    assert.equal(selectCoreTests(["apps/studio/src/app.tsx"], packages).mode, "none");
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
    const { mode, rust } = selectPackageTests(["packages/agent-protocol/conformance/hpke.json"], twinned);
    assert.deepEqual([mode, rust], ["none", true]);
  });

  it("runs the deploy programs' engine tests for a change to them or to a crate they are built from", () => {
    const programs = [pkg("@telorun/oci-client", "packages/oci-client/nodejs"), pkg("@telorun/hub-web", "apps/hub-web")];
    for (const file of ["apps/agent/src/agent.rs", "packages/http-transport/src/lib.rs", "packages/oci-client/rust/src/lib.rs", "Cargo.lock"]) {
      assert.equal(selectPackageTests([file], programs).deploy, true, file);
    }
    assert.equal(selectPackageTests(["apps/hub-web/src/app.tsx"], programs).deploy, false);
    assert.equal(selectPackageTests(["kernel/nodejs/src/kernel.ts"], programs).deploy, true);
  });

  it("runs cargo for what the control plane's tests read: its migrations and the protocol's runner", () => {
    const protocol = [...packages, pkg("@telorun/deploy-protocol", "packages/deploy-protocol/nodejs")];
    const migration = selectPackageTests(["apps/control-plane/src/store/migrations/0001_initial.sql"], protocol);
    assert.deepEqual([migration.mode, migration.rust], ["none", true]);
    assert.equal(selectPackageTests(["packages/deploy-protocol/nodejs/src/conformance/runner.ts"], protocol).rust, true);
    assert.equal(selectPackageTests(["packages/deploy-protocol/nodejs/tests/schema.test.ts"], protocol).rust, false);
  });

  it("builds and tests Studio's desktop shell only for a change under its crate", () => {
    const studio = [...packages, pkg("@telorun/studio", "apps/studio")];
    assert.equal(selectPackageTests(["apps/studio/src-tauri/src/local_server.rs"], studio).shell, true);
    assert.equal(selectPackageTests(["apps/studio/src-tauri/Cargo.toml"], studio).shell, true);
    assert.equal(selectPackageTests(["apps/studio/src/main.tsx"], studio).shell, false);
    assert.equal(selectPackageTests(["kernel/nodejs/src/kernel.ts"], studio).shell, true);
  });

  it("runs cargo and the deploy jobs alone for the install scripts and the agent and control plane images", () => {
    for (const file of ["apps/control-plane/install/control-plane.sh", "apps/control-plane/Dockerfile", "apps/agent/install/docker.sh", "apps/agent/Dockerfile", "apps/agent/Dockerfile.dockerignore", "apps/control-plane/Dockerfile.dockerignore"]) {
      const selected = selectPackageTests([file], packages);
      assert.deepEqual([selected.mode, selected.rust, selected.deploy, selected.suites], ["none", true, true, false], file);
      assert.equal(selectCoreTests([file], packages).mode, "none", file);
    }
  });
});
