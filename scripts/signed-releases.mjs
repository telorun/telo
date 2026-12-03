#!/usr/bin/env node
// The record of what each release key signed: `packages/release-signature/signed-releases.json`,
// one row `{ product, version, keyid, payload }` per signed release, candidates included,
// `payload` the digest of its DSSE payload. A key that stops signing is closed over exactly
// the rows that name it (the rotation in `packages/release-signature/README.md`).
//
// Run by Record release on main, after the record of `--tag`: the rows of every release of that
// tag's line — each `v*` tag and each `apps/control-plane@*` tag whose release commit the tag's
// release commit holds and main's history does not — read from the `release.dsse.json` and
// `release-keys.dsse.json` attached to its GitHub release. A release with no signature attached
// adds no row (one published before signing, or whose signing job has not run yet: the job
// dispatches Record release again once it has). Each row is proven before it is written: the
// keys file attached beside it verifies against the embedded roots, and the envelope carries a
// signature of a key that file lists.
//
// Usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/repo node scripts/signed-releases.mjs --tag <recorded tag>

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { releaseCommitOf, releaseCommitsOf } from "./release-commit.mjs";
import { ROOT } from "./version-line.mjs";

const signature = await import(pathToFileURL(join(ROOT, "packages", "release-signature", "nodejs", "dist", "index.js")).href);

export const SIGNED_RELEASES = join(ROOT, "packages", "release-signature", "signed-releases.json");
const PATTERNS = ["refs/tags/v*", "refs/tags/apps/control-plane@*"];

/** What a release tag is a release of, or null for a tag no signed release is made under. */
export function productOf(tag) {
  const telo = /^v(\d+\.\d+\.\d+(?:-rc\.\d+)?)$/.exec(tag);
  if (telo) return { product: "telo", version: telo[1] };
  const controlPlane = /^apps\/control-plane@(\d+\.\d+\.\d+(?:-rc\.\d+)?)$/.exec(tag);
  if (controlPlane) return { product: "control-plane", version: controlPlane[1] };
  return null;
}

/** The release tags of `tag`'s line: those whose release commit it holds and `base` (main's history) does not. */
export function lineTags({ cwd = ROOT, tag, base = "HEAD" }) {
  const release = releaseCommitOf({ cwd, tag });
  const forkPoint = execFileSync("git", ["merge-base", base, release], { cwd, encoding: "utf8" }).trim();
  const line = new Set(
    execFileSync("git", ["rev-list", release, `^${forkPoint}`], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\n")
      .filter(Boolean),
  );
  return [...releaseCommitsOf({ cwd, patterns: PATTERNS })]
    .filter(([name, commit]) => line.has(commit) && productOf(name))
    .map(([name]) => name)
    .sort();
}

/** The row of a release's two attached envelopes (text), proven; refused when they do not prove it. */
export function rowOf({ tag, release, keys, roots }) {
  const expected = productOf(tag);
  let set;
  try {
    set = signature.currentReleaseKeys({ embedded: keys, ...(roots ? { roots } : {}) });
  } catch (error) {
    throw new Error(`${tag}: its release-keys.dsse.json does not verify against the roots this tree embeds: ${error.message}`, { cause: error });
  }
  const envelope = signature.parseEnvelope(JSON.parse(release));
  if (envelope.payloadType !== signature.RELEASE_PAYLOAD_TYPE) throw new Error(`${tag}: release.dsse.json is no release envelope.`);
  const payload = signature.validateReleasePayload(JSON.parse(Buffer.from(envelope.payload, "base64url").toString("utf8")));
  if (payload.product !== expected.product || payload.version !== expected.version) {
    throw new Error(`${tag}: its release.dsse.json signs ${payload.product} ${payload.version}.`);
  }
  const keyid = signature.verifiedBy(envelope, new Map(set.keys.keys.map((key) => [key.keyid, key.publicKey])));
  if (keyid === null) throw new Error(`${tag}: release.dsse.json carries no signature of a key its release-keys.dsse.json (version ${set.keys.version}) lists.`);
  return { product: payload.product, version: payload.version, keyid, payload: signature.payloadDigest(envelope) };
}

/** `existing` with `rows` added, one per product and version, ordered by product then version. */
export function mergeRows(existing, rows) {
  const merged = new Map(existing.map((row) => [`${row.product}@${row.version}`, row]));
  for (const row of rows) {
    const key = `${row.product}@${row.version}`;
    const held = merged.get(key);
    if (held && (held.keyid !== row.keyid || held.payload !== row.payload)) {
      throw new Error(`${row.product} ${row.version} is recorded as ${held.payload} by ${held.keyid}, and is now attached as ${row.payload} by ${row.keyid}.`);
    }
    merged.set(key, row);
  }
  return [...merged.values()].sort(
    (a, b) => a.product.localeCompare(b.product) || signature.compareSemver(a.version, b.version),
  );
}

export function serializeRows(rows) {
  return `${JSON.stringify(rows, null, 2)}\n`;
}

/**
 * The text of an asset of the GitHub release `tag`, or undefined when that release or asset does not
 * exist. `github(path, init?)` answers like `fetch` over the repository's API.
 */
export async function releaseAsset({ github, tag, name }) {
  let release;
  for (let page = 1; !release; page++) {
    const listed = await github(`/releases?per_page=100&page=${page}`);
    if (!listed.ok) throw new Error(`Listing releases failed: ${listed.status} ${await listed.text()}`);
    const releases = await listed.json();
    if (releases.length === 0) return undefined;
    release = releases.find((candidate) => candidate.tag_name === tag);
  }
  const asset = release.assets.find((candidate) => candidate.name === name);
  if (!asset) return undefined;
  const fetched = await github(`/releases/assets/${asset.id}`, { headers: { accept: "application/octet-stream" } });
  if (!fetched.ok) throw new Error(`Reading ${name} of ${tag} failed: ${fetched.status} ${await fetched.text()}`);
  return await fetched.text();
}

/** The rows of the releases `tags` name that carry a signature. */
export async function signedRows({ tags, github, report = console.log }) {
  const rows = [];
  for (const tag of tags) {
    const release = await releaseAsset({ github, tag, name: "release.dsse.json" });
    if (release === undefined) {
      report(`signed-releases: ${tag} carries no release.dsse.json; no row.`);
      continue;
    }
    const keys = await releaseAsset({ github, tag, name: "release-keys.dsse.json" });
    if (keys === undefined) throw new Error(`${tag} carries release.dsse.json and no release-keys.dsse.json.`);
    rows.push(rowOf({ tag, release, keys }));
  }
  return rows;
}

async function main() {
  const at = process.argv.indexOf("--tag");
  const tag = at === -1 ? undefined : process.argv[at + 1];
  const { GH_TOKEN: token, GITHUB_REPOSITORY: repository } = process.env;
  if (!tag || !token || !repository) throw new Error("usage: signed-releases.mjs --tag <tag> (env GH_TOKEN, GITHUB_REPOSITORY)");
  const github = (path, init = {}) =>
    fetch(`https://api.github.com/repos/${repository}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", ...init.headers },
    });
  const tags = lineTags({ tag });
  const rows = await signedRows({ tags, github });
  const before = readFileSync(SIGNED_RELEASES, "utf8");
  const after = serializeRows(mergeRows(JSON.parse(before), rows));
  if (after !== before) writeFileSync(SIGNED_RELEASES, after);
  console.log(`signed-releases: ${rows.length} signed release(s) of ${tags.length} tag(s) on ${tag}'s line${after === before ? ", all recorded already" : ""}.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`::error::signed-releases: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
