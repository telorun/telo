// Telo's own musl build of Node: the committed pins are of the carrier's Node, and only the
// pinned bytes are used. Run: node --test scripts/tests/*.test.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fetchRuntime, pinProblem, readPins } from "../../cli/nodejs/scripts/fetch-musl-runtime.mjs";

const out = mkdtempSync(join(tmpdir(), "telo-musl-node-runtime-"));
after(() => rmSync(out, { recursive: true, force: true }));

const bytes = Buffer.from("node");
const hash = createHash("sha256").update(bytes).digest("hex");
const pins = { version: "24.1.0", revision: 2, sha256: { amd64: hash, arm64: hash } };

describe("the musl Node runtime", () => {
  it("is pinned at the carrier's Node version", () => {
    assert.equal(pinProblem(readPins()), undefined);
  });

  it("is refused when the carrier moved and the pins did not", () => {
    assert.match(pinProblem(pins, "24.2.0"), /pins Node 24\.1\.0, but the carrier is 24\.2\.0/);
  });

  it("is fetched from its own release", async () => {
    const urls = [];
    const fetchImpl = async (url) => (urls.push(url), new Response(bytes));
    const file = await fetchRuntime({ pins, version: "24.1.0", arch: "arm64", out: join(out, "good"), fetchImpl });
    assert.deepEqual(readFileSync(file), bytes);
    assert.match(urls[0], /\/musl-node-runtime-v24\.1\.0-2\/node-v24\.1\.0-linux-arm64-musl$/);
  });

  it("is refused, and not written, when a byte differs from the pin", async () => {
    const fetchImpl = async () => new Response("nodf");
    await assert.rejects(fetchRuntime({ pins, version: "24.1.0", arch: "amd64", out: join(out, "bad"), fetchImpl }), /musl-node-runtime\.json pins/);
    assert.equal(existsSync(join(out, "bad")), false);
  });
});
