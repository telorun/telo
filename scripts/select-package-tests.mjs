#!/usr/bin/env node
// Decides which workspace packages a pull request's CI builds and tests, and
// which of the suites that are not per-package it runs at all.
//
//   git diff --name-only origin/main...HEAD | node scripts/select-package-tests.mjs
//
// Reads the changed paths on stdin, one per line, and prints one JSON object:
//
//   mode                "full" | "selected" | "none"
//   reason              why, in a sentence — written to the job summary
//   packages            the packages whose tests run (empty unless "selected")
//   testArgs            pnpm `--filter` pairs for `pnpm -r … test`
//   buildArgs           pnpm `--filter` pairs for `pnpm -r … run build`
//   packageIntegration  whether a selected package has a `test:integration`
//   suites              whether the example / starter / blueprint suites and the
//                       cross-platform manifest checks run
//   rust                whether the cargo job runs
//   shell               whether Studio's desktop shell crate (`apps/studio/src-tauri`, its own
//                       workspace, no path dependency) is built and tested on Windows and macOS
//   deploy              whether the control plane's and the agent's tests that drive
//                       a container engine run, and their memory is measured
//   core                { mode, buildArgs, testArgs } for the analyzer, kernel, CLI
//                       alone — the macOS and Windows core jobs and the Linux analyzer corpus job. mode
//                       is "full" (all three run) or "none"; every runtime change, shared
//                       file or unowned file reaches them
//
// CONSERVATIVE BY CONSTRUCTION. A package's tests are selected only when every
// changed file is either inside a package outside the runtime and the standard
// library, or something no test reads. Anything else runs everything:
//
//   - the runtime and the standard library (`RUNTIME`): their tests read each
//     other's manifests and built output through paths no `package.json`
//     declares, so the dependency graph is not the whole truth there;
//   - what every package stands on (`SHARED`);
//   - a file no package owns that is not known to be inert (`INERT`).
//
// The caller fails open the same way: no answer from this script is a full run.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const RUNTIME = /^(kernel|analyzer|sdk|templating|cel|cli|modules)\//;
const SHARED =
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig[^/]*\.json|vitest[^/]*|\.npmrc|\.github\/workflows\/test\.yml|scripts\/select-package-tests\.mjs)$/;
const INERT = /\.md$|^(docs|\.changes|\.claude|\.github|\.vscode)\//;
const SUITES = /^(examples|starters|blueprints)\//;
/** Crates and what they read. A component in Rust alone keeps its vectors beside its sources; the install
    scripts are run by the control plane's tests, and its image is built by the deploy jobs. */
const RUST = /(^|\/)rust\/|\.rs$|(^|\/)Cargo\.(toml|lock)$|^rust-toolchain|^packages\/agent-protocol\/conformance\/|^packages\/sessions\/vectors\/|^packages\/runner-protocol\/vectors\/|^apps\/control-plane\/(.*\.sql$|install\/|Dockerfile(\.dockerignore)?$)|^apps\/agent\/(config-schema\.json$|upstream-releases\.json$|tests\/front-proxies\/|install\/|Dockerfile(\.dockerignore)?$)/;
/** Studio's desktop shell: a crate outside the root Cargo workspace, which no other job compiles. */
const SHELL = /^apps\/studio\/src-tauri\//;
/** The control plane, the agent and every crate they are built from. */
const DEPLOY =
  /^apps\/(control-plane|agent)\/|^packages\/(agent-protocol|http-transport|deploy-protocol|release-signature|secret-seed|application-archive|oci-client)\/|^Cargo\.(toml|lock)$/;
/** The deploy protocol's runner, which the control plane's own tests run. */
const RUNNER = /^packages\/deploy-protocol\/nodejs\/(src|bin)\//;
/** What a component's Node package and its crate both read: the vectors, schema and embedded files above them. */
const TWINNED =
  /^packages\/(application-archive|deploy-protocol|release-signature|secret-seed)\/(conformance\/|[^/]+-schema\.json$|release-[^/]+\.json$)/;

/** The packages the macOS and Windows core job tests. */
const CORE = ["@telorun/analyzer", "@telorun/kernel", "@telorun/cli"];

/** A selected package's tests may start the CLI without declaring it. */
const ALWAYS_BUILT = "@telorun/cli";

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

function workspacePackages() {
  const listed = JSON.parse(
    execFileSync("pnpm", ["ls", "-r", "--depth", "-1", "--json"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      shell: process.platform === "win32",
    }),
  );
  const packages = [];
  for (const entry of listed) {
    const dir = relative(ROOT, entry.path).split(sep).join("/");
    if (!entry.name || dir === "") continue;
    const manifest = JSON.parse(readFileSync(join(entry.path, "package.json"), "utf8"));
    packages.push({
      name: entry.name,
      dir,
      scripts: manifest.scripts ?? {},
      dependsOn: DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})),
    });
  }
  return packages;
}

function ownerOf(file, packages) {
  let owner = null;
  for (const pkg of packages) {
    if (!file.startsWith(`${pkg.dir}/`)) continue;
    if (!owner || pkg.dir.length > owner.dir.length) owner = pkg;
  }
  const twin = owner ? null : TWINNED.exec(file);
  return twin ? (packages.find((pkg) => pkg.dir === `packages/${twin[1]}/nodejs`) ?? null) : owner;
}

function withDependents(names, packages) {
  const reached = new Set(names);
  let grew = true;
  while (grew) {
    grew = false;
    for (const pkg of packages) {
      if (reached.has(pkg.name)) continue;
      if (!pkg.dependsOn.some((name) => reached.has(name))) continue;
      reached.add(pkg.name);
      grew = true;
    }
  }
  return reached;
}

const filters = (names, suffix = "") => names.flatMap((name) => ["--filter", `${name}${suffix}`]);

/** Whether the diff reaches the core packages; same fail-open rules as below. */
export function selectCoreTests(changed, packages) {
  const none = { mode: "none", buildArgs: [], testArgs: [] };
  const touched = new Set();
  let reached = false;
  for (const file of changed) {
    if (RUNTIME.test(file) || SHARED.test(file)) {
      reached = true;
      break;
    }
    const owner = ownerOf(file, packages);
    if (owner) touched.add(owner.name);
    else if (!INERT.test(file) && !SUITES.test(file) && !RUST.test(file)) {
      reached = true;
      break;
    }
  }
  if (!reached) reached = CORE.some((name) => withDependents(touched, packages).has(name));
  if (!reached) return none;
  const present = CORE.filter((name) => packages.some((pkg) => pkg.name === name));
  return { mode: "full", buildArgs: filters(present, "..."), testArgs: filters(present) };
}

export function selectPackageTests(changed, packages) {
  const everything = (reason) => ({
    mode: "full",
    reason,
    packages: [],
    testArgs: [],
    buildArgs: [],
    packageIntegration: true,
    suites: true,
    rust: true,
    shell: true,
    deploy: true,
  });

  const touched = new Set();
  let suites = false;
  let rust = false;
  const deploy = changed.some((file) => DEPLOY.test(file));
  const shell = changed.some((file) => SHELL.test(file));
  for (const file of changed) {
    if (RUNTIME.test(file)) return everything(`\`${file}\` is part of the runtime or the standard library`);
    if (SHARED.test(file)) return everything(`\`${file}\` is something every package stands on`);
    if (SUITES.test(file)) suites = true;
    if (RUST.test(file) || TWINNED.test(file) || RUNNER.test(file)) rust = true;
    const owner = ownerOf(file, packages);
    if (owner) touched.add(owner.name);
    else if (!INERT.test(file) && !SUITES.test(file) && !RUST.test(file)) {
      return everything(`\`${file}\` belongs to no package and is not known to be inert`);
    }
  }

  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const selected = [...withDependents(touched, packages)].sort();
  const runtime = selected.find((name) => RUNTIME.test(`${byName.get(name).dir}/`));
  if (runtime) return everything(`\`${runtime}\`, in the runtime, depends on a changed package`);
  const has = (script) => selected.filter((name) => script in byName.get(name).scripts);
  if (selected.length === 0) {
    return {
      mode: "none",
      reason: "No package is reached by this change",
      packages: [],
      testArgs: [],
      buildArgs: [],
      packageIntegration: false,
      suites,
      rust,
      shell,
      deploy,
    };
  }
  return {
    mode: "selected",
    reason: `Changed: ${[...touched].sort().join(", ")}`,
    packages: selected,
    testArgs: filters(has("test")),
    buildArgs: filters([...new Set([...has("build"), ALWAYS_BUILT])], "..."),
    packageIntegration: has("test:integration").length > 0,
    suites,
    rust,
    shell,
    deploy,
  };
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const changed = readFileSync(0, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const packages = workspacePackages();
  const answer = { ...selectPackageTests(changed, packages), core: selectCoreTests(changed, packages) };
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
