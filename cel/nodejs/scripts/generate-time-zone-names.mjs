#!/usr/bin/env node
/**
 * Writes `cel/nodejs/src/signatures/time-zone-names.json`, the names both engines admit as a
 * time zone, from the IANA time zone database release the Rust engine's `jiff-tzdb` pin
 * bundles.
 *
 * The archive is `tzdata<release>.tar.gz`, pinned by its SHA-256 below and refused when it
 * does not hash to it, so the output is a function of the pin alone. Run it with no argument
 * to fetch the archive, or hand it a copy on disk:
 *
 *   node cel/nodejs/scripts/generate-time-zone-names.mjs [--archive <path to tzdata.tar.gz>]
 *
 * A name is every `Zone` and `Link` name of the files `zic` compiles in the database's
 * default build (`backzone` is not one), kept when it is `UTC` or holds a `/`. Moving the
 * release is one re-pin of this script and of `jiff-tzdb` together; the Rust crate's test
 * holds the two to each other. The data is in the public domain. The output is never edited
 * by hand: change this script and run it again.
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

export const TZDATA_RELEASE = "2026c";
export const TZDATA_URL = `https://data.iana.org/time-zones/releases/tzdata${TZDATA_RELEASE}.tar.gz`;
export const TZDATA_SHA256 = "e4a178a4477f3d0ea77cc31828ff72aa38feff8d61aa13e7e99e142e9d902be4";

/** The source files of the default build: the Makefile's `TDATA`. */
const SOURCE_FILES = [
  "africa",
  "antarctica",
  "asia",
  "australasia",
  "europe",
  "northamerica",
  "southamerica",
  "etcetera",
  "factory",
  "backward",
];

const OUTPUT = new URL("../src/signatures/time-zone-names.json", import.meta.url);

async function readArchive(path) {
  if (path !== undefined) return readFileSync(path);
  const response = await fetch(TZDATA_URL);
  if (!response.ok) throw new Error(`fetching ${TZDATA_URL} answered ${response.status} ${response.statusText}`);
  return Buffer.from(await response.arrayBuffer());
}

/** The regular files of a ustar archive, by name. */
function untar(archive) {
  const files = new Map();
  for (let at = 0; at + 512 <= archive.length; ) {
    const header = archive.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (from, length) => header.toString("latin1", from, from + length).replace(/\0.*$/s, "");
    const name = field(0, 100);
    const size = parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1);
    if (type === "0" || type === "") files.set(name, archive.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** Every `Zone` and `Link` name a source file declares. */
function declaredNames(file, text) {
  const names = [];
  for (const raw of text.split("\n")) {
    const fields = raw.replace(/#.*$/, "").trim().split(/\s+/);
    if (raw.startsWith("Zone")) {
      if (fields[0] !== "Zone" || fields.length < 2) throw new Error(`${file}: an unreadable Zone line: ${raw}`);
      names.push(fields[1]);
    } else if (raw.startsWith("Link")) {
      if (fields[0] !== "Link" || fields.length !== 3) throw new Error(`${file}: an unreadable Link line: ${raw}`);
      names.push(fields[2]);
    } else if (/^[ZL]/.test(raw)) {
      throw new Error(`${file}: a line abbreviating Zone or Link, which this script does not read: ${raw}`);
    }
  }
  return names;
}

function asciiLower(text) {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

async function main() {
  const at = process.argv.indexOf("--archive");
  const archive = await readArchive(at === -1 ? undefined : process.argv[at + 1]);
  const digest = createHash("sha256").update(archive).digest("hex");
  if (digest !== TZDATA_SHA256) {
    throw new Error(`the archive hashes to ${digest}, and tzdata ${TZDATA_RELEASE} is ${TZDATA_SHA256}`);
  }
  const files = untar(gunzipSync(archive));
  const version = files.get("version")?.toString("utf8").trim();
  if (version !== TZDATA_RELEASE) throw new Error(`the archive's version is ${version}, not ${TZDATA_RELEASE}`);

  const declared = new Set();
  for (const file of SOURCE_FILES) {
    const text = files.get(file);
    if (text === undefined) throw new Error(`the archive holds no ${file}`);
    for (const name of declaredNames(file, text.toString("utf8"))) declared.add(name);
  }
  const names = [...declared].filter((name) => name === "UTC" || name.includes("/")).sort();

  const lowered = new Map();
  for (const name of names) {
    const held = lowered.get(asciiLower(name));
    if (held !== undefined) throw new Error(`${held} and ${name} differ only in letter case`);
    lowered.set(asciiLower(name), name);
  }

  writeFileSync(OUTPUT, `${JSON.stringify({ tzdata: TZDATA_RELEASE, names }, null, 2)}\n`);
  process.stdout.write(`wrote ${names.length} names of tzdata ${TZDATA_RELEASE} of ${declared.size} declared\n`);
}

await main();
