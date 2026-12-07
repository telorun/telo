// A chart is vendored bottom-up in a scratch copy, the checkout left as it was.
// Run: node --test scripts/tests/publish-charts.test.mjs

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { vendorInScratch } from "../publish-charts.mjs";

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

describe("vendorInScratch", () => {
  it("runs helm dependency update on every chart with dependencies, deepest first, and leaves the checkout alone", () => {
    const root = mkdtempSync(join(tmpdir(), "telo-charts-"));
    const bin = mkdtempSync(join(tmpdir(), "telo-helm-"));
    made.push(root, bin);
    put(root, "top/Chart.yaml", "name: top\ndependencies:\n  - { name: mid, repository: file://../mid }\n");
    put(root, "mid/Chart.yaml", "name: mid\ndependencies:\n  - { name: leaf, repository: file://../leaf }\n");
    put(root, "leaf/Chart.yaml", "name: leaf\n");
    put(root, "top/charts/stale.tgz", "stale");
    put(root, "top/Chart.lock", "lock");
    const log = join(bin, "calls");
    put(bin, "helm", `#!/bin/sh\necho "$4" >> "${log}"\nmkdir -p "$4/charts"\necho generated > "$4/Chart.lock"\n`);
    chmodSync(join(bin, "helm"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    const scratch = mkdtempSync(join(tmpdir(), "telo-scratch-"));
    made.push(scratch);
    try {
      const packaged = vendorInScratch(root, join(root, "top"), scratch);
      assert.equal(packaged, join(scratch, "top"));
    } finally {
      process.env.PATH = path;
    }
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [join(scratch, "mid"), join(scratch, "top")]);
    assert.equal(existsSync(join(scratch, "top/Chart.lock")), false);
    assert.equal(existsSync(join(scratch, "top/charts/stale.tgz")), false);
    assert.equal(readFileSync(join(root, "top/Chart.lock"), "utf8"), "lock");
    assert.equal(existsSync(join(root, "top/charts/stale.tgz")), true);
  });
});
