#!/usr/bin/env node
/**
 * The test manifests' targets check.
 *
 * The kernel runs only what a manifest's `targets:` names (and what those
 * reach through `!ref`), so an `Assert.*` document nothing reaches never runs
 * and its expectation goes stale unseen. Scans every test manifest — a
 * `tests/` directory's `.yaml` files, `__fixtures__` and the roots
 * `test-suite.yaml` excludes left out — and fails on each top-level `Assert.*`
 * document that no `!ref` chain from `targets:` reaches.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isMap, isScalar, isSeq, parseAllDocuments, visit } from "yaml";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRUNED = new Set(["node_modules", "__fixtures__", ".claude", ".git", "apps", "examples", "starters", "blueprints", "workspace", "target", "dist"]);

function testManifests(dir, inTests, found) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (PRUNED.has(entry.name) || (dir === repoRoot && entry.name.startsWith("."))) continue;
      testManifests(path, inTests || entry.name === "tests", found);
    } else if (inTests && entry.name.endsWith(".yaml")) {
      found.push(path);
    }
  }
  return found;
}

/** Every `!ref <name>` written beneath a node, by local name. */
function refsIn(node) {
  const names = new Set();
  visit(node, {
    Scalar(_key, scalar) {
      if (scalar.tag === "!ref" && typeof scalar.value === "string") names.add(scalar.value);
    },
  });
  return names;
}

function unreached(text) {
  const documents = parseAllDocuments(text);
  for (const document of documents) {
    if (document.errors.length > 0) throw document.errors[0];
  }
  const [application, ...rest] = documents;
  if (application?.get("kind") !== "Telo.Application") return [];
  const byName = new Map();
  for (const document of rest) {
    const name = document.getIn(["metadata", "name"]);
    if (typeof name === "string") byName.set(name, document);
  }
  const reached = new Set();
  const pending = [...refsIn(application.get("targets", true))];
  while (pending.length > 0) {
    const name = pending.pop();
    if (reached.has(name) || !byName.has(name)) continue;
    reached.add(name);
    pending.push(...refsIn(byName.get(name).contents));
  }
  return rest
    .filter((document) => typeof document.get("kind") === "string" && document.get("kind").startsWith("Assert."))
    .map((document) => document.getIn(["metadata", "name"]))
    .filter((name) => typeof name === "string" && !reached.has(name));
}

let failed = 0;
const files = testManifests(repoRoot, false, []).sort();
for (const file of files) {
  const names = unreached(readFileSync(file, "utf8"));
  if (names.length === 0) continue;
  failed += names.length;
  console.error(`${relative(repoRoot, file)}: ${names.length} assertion(s) no target reaches, so they never run:`);
  for (const name of names) console.error(`  - ${name}`);
}
if (failed > 0) process.exit(1);
console.log(`${files.length} test manifests: every top-level Assert.* document is reached from 'targets:'.`);
