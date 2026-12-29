#!/usr/bin/env node
/**
 * Download Telo's own build of the Node runtime a musl `telo` executable is injected into.
 *
 *   node scripts/fetch-musl-runtime.mjs --arch amd64|arm64 --out <dir>
 *
 * Writes `<dir>/node`: the asset of the release `musl-node-runtime-v<version>-<revision>` that
 * `musl-node-runtime.json` pins, refused unless its bytes have the hash pinned there and the pins
 * are of the carrier's Node (`src/carrier-runtime.ts`). It never compiles one: that takes an hour
 * or two and belongs to `.github/workflows/musl-node-runtime.yml`, which prints the pins.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { CARRIER_NODE_VERSION } from "../src/carrier-runtime.ts";

const WORKFLOW = ".github/workflows/musl-node-runtime.yml";
const PINS = path.join(path.dirname(fileURLToPath(import.meta.url)), "musl-node-runtime.json");

export const readPins = () => JSON.parse(fs.readFileSync(PINS, "utf8"));

/** Why `pins` cannot give the runtime of `version`, or undefined. */
export function pinProblem(pins, version = CARRIER_NODE_VERSION) {
  if (pins.version !== version) {
    return `musl-node-runtime.json pins Node ${pins.version}, but the carrier is ${version}: set its version, and its revision to 1, then commit the hashes ${WORKFLOW} prints.`;
  }
  const missing = ["amd64", "arm64"].filter((arch) => !/^[0-9a-f]{64}$/.test(pins.sha256?.[arch] ?? ""));
  if (missing.length > 0) return `musl-node-runtime.json holds no sha256 for ${missing.join(" and ")}: commit the ones ${WORKFLOW} prints.`;
  return undefined;
}

export const releaseTag = ({ version, revision }) => `musl-node-runtime-v${version}-${revision}`;
export const assetName = ({ version }, arch) => `node-v${version}-linux-${arch}-musl`;

export async function fetchRuntime({ pins, arch, out, fetchImpl = fetch, version }) {
  const problem = pinProblem(pins, version);
  if (problem) throw new Error(problem);
  const url = `https://github.com/telorun/telo/releases/download/${releaseTag(pins)}/${assetName(pins, arch)}`;
  let bytes;
  for (let attempt = 1; bytes === undefined; attempt++) {
    try {
      const response = await fetchImpl(url);
      if (!response.ok) throw Object.assign(new Error(`could not fetch ${url}: HTTP ${response.status}`), { final: response.status < 500 });
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (error.final || attempt === 4) throw error;
      process.stderr.write(`attempt ${attempt} failed (${error.message}); retrying\n`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== pins.sha256[arch]) throw new Error(`${url} has sha256 ${actual}; musl-node-runtime.json pins ${pins.sha256[arch]}`);
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, "node");
  fs.writeFileSync(file, bytes);
  fs.chmodSync(file, 0o755);
  return file;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { values } = parseArgs({ options: { arch: { type: "string" }, out: { type: "string" } } });
    if (!["amd64", "arm64"].includes(values.arch) || !values.out) throw new Error("usage: fetch-musl-runtime.mjs --arch amd64|arm64 --out <dir>");
    console.log(await fetchRuntime({ pins: readPins(), arch: values.arch, out: path.resolve(values.out) }));
  } catch (error) {
    console.error(`::error::fetch-musl-runtime: ${error.message}`);
    process.exit(1);
  }
}
