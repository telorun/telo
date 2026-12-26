#!/usr/bin/env node
/**
 * The shipped JavaScript check: what telo loads holds no comment and is ASCII, so V8
 * keeps it at one byte per character (`shippedJavaScript`). It reads:
 *
 * - every `.js`, `.mjs` and `.cjs` file a workspace package of `@telorun/cli`'s
 *   production dependency closure publishes, its bins included — the browser entries the
 *   CLI carries for a page left out;
 * - every such file in the `controller` and `library` layers of every workspace module,
 *   from the payloads `telo release check` digests, so a run after it builds nothing.
 *
 * Fails on each file holding a comment or a character beyond ASCII, naming its first.
 * The packages are built first; `scripts/build-standalone.mjs` holds its own bundle to
 * the same rule.
 */

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { shippedJavaScriptFaults } from "../kernel/nodejs/src/controller-loaders/shipped-javascript.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY_PACKAGE = "@telorun/cli";
const JAVASCRIPT = /\.[cm]?js$/;
/** Built for a page, which no kernel loads. */
const BROWSER_ENTRIES = "browser-entries/";

const failures = [];
let checked = 0;

function check(name, text) {
  checked++;
  let faults;
  try {
    faults = shippedJavaScriptFaults(text, name.endsWith(".cjs") ? "commonjs" : "module");
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const [first] = faults;
  if (!first) return;
  const what = first.fault === "comment" ? "a comment" : "a character beyond ASCII";
  failures.push(`${name}:${first.line}:${first.column}: ${what}${faults.length > 1 ? ` (and ${faults.length - 1} more)` : ""}`);
}

/** Every tracked package by name. */
function workspacePackages() {
  const files = execFileSync("git", ["ls-files", "-z", "*package.json"], { cwd: repoRoot, encoding: "utf8" });
  const packages = new Map();
  for (const file of files.split("\0").filter(Boolean)) {
    const manifest = JSON.parse(readFileSync(join(repoRoot, file), "utf8"));
    if (manifest.name) packages.set(manifest.name, { dir: join(repoRoot, dirname(file)), manifest });
  }
  return packages;
}

/** The workspace packages an installed CLI holds. */
function productionClosure(packages) {
  const reached = new Set([ENTRY_PACKAGE]);
  for (const name of reached) {
    const { dependencies, optionalDependencies, peerDependencies } = packages.get(name).manifest;
    for (const dependency of Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies })) {
      if (packages.has(dependency)) reached.add(dependency);
    }
  }
  return [...reached].sort();
}

/**
 * The JavaScript files a package publishes: what its `files` name, and the bins npm adds
 * whatever they name. An entry is a file, a directory or `<directory>/**`; any other
 * pattern is refused, since reading it wrongly would leave a file unchecked.
 */
function publishedJavaScript(name, { dir, manifest }) {
  const found = new Set();
  const bins = typeof manifest.bin === "string" ? [manifest.bin] : Object.values(manifest.bin ?? {});
  for (const entry of [...manifest.files, ...bins]) {
    const path = entry.replace(/^\.\//, "").replace(/\/(\*\*)?$/, "");
    if (/[*?!{}[\]]/.test(path)) throw new Error(`${name}: this check cannot read the files entry '${entry}'.`);
    const absolute = join(dir, path);
    const stat = statSync(absolute, { throwIfNoEntry: false });
    if (stat?.isFile()) found.add(path);
    if (!stat?.isDirectory()) continue;
    for (const file of readdirSync(absolute, { recursive: true })) found.add(`${path}/${file.split(sep).join("/")}`);
  }
  return [...found].filter((file) => JAVASCRIPT.test(file) && !file.startsWith(BROWSER_ENTRIES)).sort();
}

const packages = workspacePackages();
for (const name of productionClosure(packages)) {
  const { dir } = packages.get(name);
  const files = publishedJavaScript(name, packages.get(name));
  if (!files.some((file) => file.startsWith("dist/"))) {
    failures.push(`${name} has no built JavaScript: build it first.`);
  }
  for (const file of files) check(relative(repoRoot, join(dir, file)).split(sep).join("/"), readFileSync(join(dir, file), "utf8"));
}

const cli = (file) => import(pathToFileURL(join(repoRoot, "cli/nodejs/dist", file)).href);
const { loadWorkspace } = await cli("release/workspace.js");
const { resolveTargets } = await cli("release/targets.js");
const { readLedger } = await cli("release/ledger-store.js");
const { workspacePayloadBuilder } = await cli("release/evidence.js");

const workspace = loadWorkspace(repoRoot);
const { targets, assigned } = resolveTargets(workspace, readLedger(workspace.root), {});
const builder = workspacePayloadBuilder(workspace.root, assigned);
for (const module of workspace.modules) {
  const target = targets.get(module.key);
  if (!target) {
    failures.push(`${module.key}: no publish destination was resolved for it.`);
    continue;
  }
  const payload = await builder.payload(module.manifestPath, target.destination);
  const layered = [
    { at: module.key, layers: payload.layers },
    ...payload.nested.map((nested) => ({ at: `${module.key}/${dirname(nested.path)}`, layers: nested.layers })),
  ];
  for (const { at, layers } of layered) {
    for (const layer of layers) {
      if (layer.role !== "controller" && layer.role !== "library") continue;
      for (const file of layer.files) {
        if (!JAVASCRIPT.test(file.name)) continue;
        if (file.content) check(`${at}/${file.name}`, new TextDecoder().decode(file.content));
        else failures.push(`${at}/${file.name}: its bytes are fetched, so what it holds is not checked.`);
      }
    }
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  console.error(`\n${failures.length} of ${checked} shipped JavaScript files hold a comment or a character beyond ASCII.`);
  console.error("A built package is stripped by scripts/strip-shipped-javascript.mjs after each `tsc`; a file written by hand holds none.");
  process.exit(1);
}
console.log(`${checked} shipped JavaScript files hold no comment and are ASCII.`);
