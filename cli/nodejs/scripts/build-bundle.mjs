#!/usr/bin/env node
/**
 * Build `dist/telo.cjs`, the whole CLI as the one script `bin/telo.mjs` loads,
 * from the workspace's sources (`cli-bundle.mjs`).
 *
 *   node scripts/build-bundle.mjs [--published]
 *
 * Every `@telorun/*` package and every third-party JavaScript package is inlined.
 * `esbuild` and `postject` stay packages: the first drives an executable of its
 * own, the second is one large module only packaging for macOS reads.
 *
 * The package's `build` runs it, making a build that says `V+unreleased`. The
 * `prepack` and the release image pass `--published`: the version modules and the
 * built-in vocabulary are answered as published whatever the tree holds, and the
 * finished command is asked for both before anything ships.
 */

import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { publishedVersionPlugin } from "../../../scripts/generate-telo-version.mjs";
import { teloGeneration } from "../../../scripts/version-line.mjs";
import { bundleCli, cacheKeyVersions, CLI_DIR } from "./cli-bundle.mjs";

const EXTERNAL = ["esbuild", "postject"];

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--published")) {
  console.error("usage: build-bundle.mjs [--published]");
  process.exit(2);
}
// A release build's version modules are written published too (`version-line.mjs`).
const published = args.includes("--published") || process.env.TELO_RELEASE_BUILD === "1";

const { script } = await bundleCli({
  entry: path.join(CLI_DIR, "src", "cli.ts"),
  outfile: path.join(CLI_DIR, "dist", "telo.cjs"),
  versions: await cacheKeyVersions(),
  published,
  external: EXTERNAL,
  conditions: ["source"],
  plugins: published ? [publishedVersionPlugin()] : [],
});

if (published) assertPublishedIdentity();
console.log(`build-bundle: ${path.relative(process.cwd(), script)}`);

/** Hold what ships to the version it ships as: `telo --version` and the vocabulary's own. */
function assertPublishedIdentity() {
  const { version } = teloGeneration({ published: true });
  const telo = (...rest) =>
    execFileSync(process.execPath, [path.join(CLI_DIR, "bin", "telo.mjs"), ...rest], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  const reported = telo("--version").trim();
  if (reported !== version) throw new Error(`the bundle reports itself as ${reported}, not ${version}`);
  const vocabulary = /^ {2}version: "?([^"\n]+)"?$/m.exec(telo("builtins"))?.[1];
  if (vocabulary !== version) throw new Error(`the bundle's built-in vocabulary is of ${vocabulary}, not ${version}`);
}
