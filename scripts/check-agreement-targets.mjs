#!/usr/bin/env node
/**
 * The agreement suite's targets check.
 *
 * The kernel runs only what `targets:` names, so a row of
 * `tests/check-run-agreement.yaml` missing from its `targets:` is never run and
 * its expectation goes stale unseen. Fails on every named row no target names.
 */

import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isMap, isScalar, isSeq, parseAllDocuments } from "yaml";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUITE = process.argv[2] ?? join(repoRoot, "tests/check-run-agreement.yaml");

/** The names a `targets:` list starts: `!ref <name>` or `{ ref: !ref <name> }`. */
function targetNames(targets) {
  const names = new Set();
  if (!isSeq(targets)) return names;
  for (const item of targets.items) {
    const ref = isMap(item) ? item.get("ref", true) : item;
    if (isScalar(ref) && ref.tag === "!ref" && typeof ref.value === "string") names.add(ref.value);
  }
  return names;
}

function unlistedRows(text) {
  const documents = parseAllDocuments(text);
  if (!Array.isArray(documents)) throw new Error("the suite holds no documents");
  for (const document of documents) {
    if (document.errors.length > 0) throw document.errors[0];
  }
  const [application, ...rows] = documents;
  const listed = targetNames(application.get("targets", true));
  const unlisted = [];
  for (const row of rows) {
    const name = row.getIn(["metadata", "name"]);
    if (typeof name !== "string") throw new Error(`a row of kind '${row.get("kind")}' has no metadata.name`);
    if (!listed.has(name)) unlisted.push(name);
  }
  return unlisted;
}

const unlisted = unlistedRows(readFileSync(SUITE, "utf8"));
if (unlisted.length > 0) {
  console.error(`${relative(repoRoot, SUITE)}: ${unlisted.length} row(s) are not listed in 'targets:', so they never run:`);
  for (const name of unlisted) console.error(`  - !ref ${name}`);
  process.exit(1);
}
console.log(`${relative(repoRoot, SUITE)}: every row is listed in 'targets:'.`);
