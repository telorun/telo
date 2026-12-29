/**
 * The better-sqlite3 release the module pins, fetched and held to its registry integrity, and
 * the two helpers the module's build scripts share.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** better-sqlite3 releases the scripts know the registry's integrity of. A bump of the version in
 *  `nodejs/package.json` adds its `dist.integrity` here. */
const SOURCE_INTEGRITY = {
  "12.8.0": "sha512-RxD2Vd96sQDjQr20kdP+F+dK/1OUNiVOl200vKBZY8u0vTwysfolF6Hq+3ZK2+h8My9YvZhHsF+RSGZW2VYrPQ==",
};

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A dropped connection or a 5xx is tried again, four attempts in all; the last failure is thrown. */
export async function download(url) {
  for (let attempt = 1; ; attempt++) {
    process.stderr.write(`fetching ${url}\n`);
    try {
      const response = await fetch(url);
      if (response.status >= 500) throw new Error(`could not fetch ${url}: HTTP ${response.status}`);
      if (!response.ok) throw Object.assign(new Error(`could not fetch ${url}: HTTP ${response.status}`), { final: true });
      return Buffer.from(await response.arrayBuffer());
    } catch (err) {
      if (err.final || attempt === 4) throw err;
      process.stderr.write(`attempt ${attempt} failed (${err.message}); retrying\n`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
}

/** The version `nodejs/package.json` pins the bundled wrapper at: the addon is built from the same. */
export function betterSqliteVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(MODULE_DIR, "nodejs", "package.json"), "utf8"));
  const version = pkg.dependencies?.["better-sqlite3"];
  if (!version) throw new Error("nodejs/package.json pins no better-sqlite3");
  return version;
}

/** The npm tarball, held to the integrity written above. */
export async function wrapperSource(version, directory) {
  const integrity = SOURCE_INTEGRITY[version];
  if (!integrity) throw new Error(`better-sqlite3 ${version} has no integrity in SOURCE_INTEGRITY; add its registry dist.integrity`);
  const file = path.join(directory, `better-sqlite3-${version}.tgz`);
  const matches = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}` === integrity;
  if (!fs.existsSync(file) || !matches(fs.readFileSync(file))) {
    const bytes = await download(`https://registry.npmjs.org/better-sqlite3/-/better-sqlite3-${version}.tgz`);
    if (!matches(bytes)) throw new Error(`better-sqlite3-${version}.tgz does not match the integrity ${integrity}`);
    fs.writeFileSync(file, bytes);
  }
  return file;
}
