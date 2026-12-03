#!/usr/bin/env node
// The day-one guard: a published package or an image must not embed the committed TEST roots.
//
//   node scripts/check-release-roots.mjs                    always checks (image builds call this)
//   node scripts/check-release-roots.mjs --when-publishing  checks only under `pnpm publish` / `npm publish`
//
// A Rust build is held to the same by TELO_REQUIRE_RELEASE_ROOTS=1 (rust/build.rs), with no Node.
//
// `prepack` runs it with --when-publishing: the release planner packs the package to digest it
// (`npm_command=pack`), and an ordinary CI run must stay green with the test roots.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const whenPublishing = process.argv.includes("--when-publishing");

if (whenPublishing && process.env.npm_command !== "publish" && process.env.TELO_REQUIRE_RELEASE_ROOTS !== "1") process.exit(0);

if (JSON.parse(readFileSync(join(here, "..", "release-roots.json"), "utf8")).testRoots !== false) {
  console.error(
    [
      "check-release-roots: packages/release-signature/release-roots.json still holds the committed TEST root keys, so a build",
      "published or put in an image would trust signatures anyone can forge.",
      "The maintainer must create the offline root keys (the root ceremony in the package README), replace both",
      "keys in that file, set testRoots to false and run node packages/release-signature/scripts/embed.mjs.",
    ].join("\n"),
  );
  process.exit(1);
}
