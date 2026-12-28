#!/usr/bin/env node
// Fails when a documentation page hardcodes a version for a ref this repo
// publishes, instead of writing the `<version>` marker the site substitutes at
// build time.
//
// The marker only helps where it is used, and nothing stopped an author from
// writing a real version beside it. That is how the docs came to name
// `sql@1.2.0` — a version line that never existed — and a `console` five minors
// behind, both of which read as current to someone copying them.
//
// It reads every tracked documentation page (`doc-page-scope.mjs`): every Markdown
// file outside `modules/`, `plans/`, `.claude/`, `node_modules`, fixtures and
// changelogs. Module READMEs and `modules/*/docs` are served by the hub raw from
// the published artifact, where nothing substitutes a marker.
//
// Usage: node scripts/check-doc-versions.mjs

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { isDocPage } from "./doc-page-scope.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { buildVersionMap, findLiteralVersionRefs } = createRequire(import.meta.url)(
  "./doc-version-markers.cjs",
);

const pages = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 })
  .split("\0")
  .filter(isDocPage);

const map = buildVersionMap();
const failures = [];

for (const rel of pages) {
  const file = join(ROOT, rel);
  if (!existsSync(file)) continue; // tracked, deleted in the working tree
  for (const hit of findLiteralVersionRefs(readFileSync(file, "utf8"), rel, map)) {
    failures.push({ rel, ...hit });
  }
}

if (failures.length === 0) {
  console.log("Doc version pins: no hardcoded versions.");
  process.exit(0);
}

console.error(
  `${failures.length} hardcoded version${failures.length === 1 ? "" : "s"} in documentation:\n`,
);
for (const f of failures) {
  console.error(
    `  ${f.rel}:${f.line}  ${f.ref}@${f.version}  (currently ${f.current})`,
  );
}
console.error(
  `\nWrite \`${"<version>"}\` instead of the version — the site substitutes it at build time ` +
    `from this repo's own manifests and package.json files.\n` +
    `A literal that is deliberate belongs in LITERAL_EXCEPTIONS in scripts/doc-version-markers.cjs, ` +
    `with the reason substituting it would be wrong.`,
);
process.exit(1);
