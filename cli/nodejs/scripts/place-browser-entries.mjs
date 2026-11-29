#!/usr/bin/env node
// Place the browser entries this telo release ships (the archive's
// `browserEntries`, `kernel/specs/builtin-vocabulary.md`) into `browser-entries/`
// beside this package, where the CLI's provider reads them
// (`src/browser-entries/builtin-browser-entry-provider.ts`).
//
//   place   build every entry from its package's sources and write it
//   check   hold the placed files to a fresh build of the same sources (and, with
//           --published, to a published identity); a drifted or missing file refuses
//
// The package's `prepack` runs both and `postpack` restores the tree, so the
// directory exists only in a pack. The kernel image's build runs `place` before
// `pnpm deploy`, and a standalone build embeds the same files as assets
// (`scripts/build-standalone.mjs`).

import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlacedBuiltinBrowserEntries, placeBuiltinBrowserEntries } from "@telorun/kernel";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DESTINATION = join(PACKAGE, "browser-entries");

const [mode, ...flags] = process.argv.slice(2);
if (mode !== "place" && mode !== "check") {
  console.error("usage: place-browser-entries.mjs place|check [--published]");
  process.exit(2);
}

const cache = mkdtempSync(join(tmpdir(), "telo-browser-entries-"));
try {
  if (mode === "place") {
    rmSync(DESTINATION, { recursive: true, force: true });
    const placed = await placeBuiltinBrowserEntries(DESTINATION, cache);
    console.log(`place-browser-entries: ${placed.join(", ")} → browser-entries/`);
  } else {
    const problems = await checkPlacedBuiltinBrowserEntries(DESTINATION, cache);
    if (flags.includes("--published")) {
      for (const name of readdirSync(DESTINATION)) {
        if (readFileSync(join(DESTINATION, name), "utf8").includes("+unreleased")) {
          problems.push(`${name} embeds an unreleased engine identity; the pack runs generate-telo-version.mjs --published first.`);
        }
      }
    }
    if (problems.length > 0) {
      console.error(`cli: refusing to pack — browser-entries/ is not what this release ships:\n  ${problems.join("\n  ")}`);
      process.exit(1);
    }
  }
} finally {
  rmSync(cache, { recursive: true, force: true });
}
