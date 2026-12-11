#!/usr/bin/env node
/**
 * The license boundary check.
 *
 * The root `LICENSE` lists every directory under each license; each listed
 * directory carries its own `LICENSE`, and everything else is MIT. One rule
 * keeps the two separable — nothing MIT depends on anything that is not — and
 * a declaration nothing checks drifts the first time a package gains a
 * convenient import. Fails when:
 *
 * - a top-level directory, or one under `apps/`, `packages/` or `ide/`, is in
 *   neither list of the root `LICENSE`, or is in both, or a listed one is gone;
 * - a listed directory has no `LICENSE`, or its text is not the MIT text at the
 *   end of the root `LICENSE` (MIT) or the one Sustainable Use text shared by
 *   every Sustainable Use directory;
 * - an MIT package or crate declares anything but MIT, or a Sustainable Use one
 *   declares MIT or points at a license file other than its directory's own;
 * - an MIT package names a Sustainable Use workspace package in its
 *   dependencies, dev dependencies or peer dependencies, or an MIT crate has a
 *   path dependency on a Sustainable Use crate; any crate declares no license;
 * - a module root has no `LICENSE`, or its module doc does not declare
 *   `license: MIT`.
 *
 * A module root is a `telo.yaml` beneath a manifest directory, outside `tests/`,
 * `__fixtures__/` and `example/`: an artifact is cut from that directory, so the
 * text has to sit inside it. Test, fixture and example manifests declare nothing.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Directories whose children, not themselves, carry a license. */
const CONTAINERS = ["apps", "packages", "ide"];

/** The MIT directories whose `telo.yaml` files are module roots. */
const MANIFEST_DIRECTORIES = ["modules", "blueprints", "apps/hub"];

const NOT_A_MODULE_ROOT = /(^|\/)(tests|__fixtures__|example)\//;
const NOT_A_PACKAGE = /(^|\/)(tests|__fixtures__)\//;
const SUSTAINABLE_USE_HEADING = "# SUSTAINABLE USE LICENSE";

const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: repoRoot,
  encoding: "utf8",
  maxBuffer: 1 << 28,
})
  .split("\n")
  .filter((file) => file && existsSync(join(repoRoot, file)));

const read = (file) => readFileSync(join(repoRoot, file), "utf8");
const failures = [];

// The root map: the header lists directories, the MIT text follows the rule.
const rootLicense = read("LICENSE");
const separator = rootLicense.indexOf("\n---\n");
if (separator < 0) {
  console.error("✗ LICENSE has no '---' line between the directory map and the MIT text.");
  process.exit(1);
}
const mitText = rootLicense.slice(separator + "\n---\n".length).replace(/^\n+/, "");
const listed = (heading) => {
  const lines = rootLicense.slice(0, separator).split("\n");
  const start = lines.findIndex((line) => line.startsWith(heading));
  if (start < 0) {
    console.error(`✗ LICENSE has no paragraph starting "${heading}".`);
    process.exit(1);
  }
  const dirs = [];
  let i = start + 1;
  while (i < lines.length && !lines[i].startsWith("    ")) i++;
  for (; i < lines.length && lines[i].startsWith("    "); i++) {
    for (const token of lines[i].trim().split(/\s+/)) dirs.push(token.replace(/\/$/, ""));
  }
  return dirs;
};
const mitDirectories = listed("MIT License");
const sustainableUseDirectories = listed("Sustainable Use License");

const beneath = (file, directories) => directories.some((dir) => file.startsWith(`${dir}/`));
const isSustainableUse = (file) => beneath(file, sustainableUseDirectories);

// Every directory is in exactly one list.
const actual = new Set();
for (const file of tracked) {
  const [top, child] = file.split("/");
  if (child === undefined || top.startsWith(".")) continue;
  if (!CONTAINERS.includes(top)) actual.add(top);
  else if (file.split("/").length > 2) actual.add(`${top}/${child}`);
}
for (const dir of actual) {
  const inMit = mitDirectories.includes(dir);
  const inSustainableUse = sustainableUseDirectories.includes(dir);
  if (!inMit && !inSustainableUse) failures.push(`${dir}/ is in neither list of the root LICENSE; add it to the MIT or the Sustainable Use list.`);
  if (inMit && inSustainableUse) failures.push(`${dir}/ is in both lists of the root LICENSE.`);
}
for (const dir of [...mitDirectories, ...sustainableUseDirectories]) {
  if (!actual.has(dir)) failures.push(`${dir}/ is listed in the root LICENSE but does not exist.`);
}

// Each listed directory carries the exact text of its license.
const licenseOf = (dir) => {
  const file = posix.join(dir, "LICENSE");
  return existsSync(join(repoRoot, file)) ? read(file) : undefined;
};
for (const dir of mitDirectories) {
  const text = licenseOf(dir);
  if (text === undefined) failures.push(`${dir}/ is an MIT directory with no LICENSE of its own.`);
  else if (text !== mitText) failures.push(`${dir}/LICENSE is not the MIT text at the end of the root LICENSE.`);
}
let sustainableUseText;
for (const dir of sustainableUseDirectories) {
  const text = licenseOf(dir);
  if (text === undefined) {
    failures.push(`${dir}/ is a Sustainable Use directory with no LICENSE of its own.`);
  } else if (!text.startsWith(SUSTAINABLE_USE_HEADING)) {
    failures.push(`${dir}/LICENSE does not start with "${SUSTAINABLE_USE_HEADING}".`);
  } else if (sustainableUseText === undefined) {
    sustainableUseText = text;
  } else if (text !== sustainableUseText) {
    failures.push(`${dir}/LICENSE differs from ${sustainableUseDirectories[0]}/LICENSE; every Sustainable Use directory carries the same text.`);
  }
}

/** The Sustainable Use directory's own LICENSE, as a path from the repository root. */
const ownLicense = (file) => {
  const dir = sustainableUseDirectories.find((candidate) => file.startsWith(`${candidate}/`));
  return posix.join(dir, "LICENSE");
};

// npm packages.
const packages = new Map();
for (const file of tracked) {
  if (posix.basename(file) !== "package.json" || NOT_A_PACKAGE.test(file)) continue;
  const pkg = JSON.parse(read(file));
  if (typeof pkg.name === "string") packages.set(pkg.name, { file, pkg });
}
for (const { file, pkg } of packages.values()) {
  if (isSustainableUse(file)) {
    const pointed = /^SEE LICENSE IN (.+)$/.exec(pkg.license ?? "")?.[1];
    if (!pointed || posix.join(posix.dirname(file), pointed) !== ownLicense(file)) {
      failures.push(`${file} is Sustainable Use and declares ${JSON.stringify(pkg.license)}; it must declare "SEE LICENSE IN <path>" naming ${ownLicense(file)}.`);
    }
    continue;
  }
  if (pkg.license !== "MIT") {
    failures.push(`${file} is MIT and declares ${JSON.stringify(pkg.license)}; it must declare "MIT".`);
  }
  const named = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]);
  for (const name of named) {
    const target = packages.get(name);
    if (target && isSustainableUse(target.file)) {
      failures.push(`${file} is MIT and depends on ${name} (${target.file}), which is Sustainable Use. An MIT package may depend only on MIT packages.`);
    }
  }
}

// Rust crates.
const crates = tracked.filter(
  (file) => posix.basename(file) === "Cargo.toml" && /^\[package\]/m.test(read(file)),
);
for (const file of crates) {
  const text = read(file);
  const license = text.match(/^license = "([^"]*)"/m)?.[1];
  const licenseFile = text.match(/^license-file = "([^"]*)"/m)?.[1];
  if (!license && !licenseFile) {
    failures.push(`${file} declares no license; a crate names "MIT" or its directory's license file.`);
    continue;
  }
  if (isSustainableUse(file)) {
    if (!licenseFile || posix.join(posix.dirname(file), licenseFile) !== ownLicense(file)) {
      failures.push(`${file} is Sustainable Use; it must declare license-file naming ${ownLicense(file)}.`);
    }
    continue;
  }
  if (license !== "MIT") {
    failures.push(`${file} is MIT and must declare license = "MIT".`);
  }
  for (const [, relative] of text.matchAll(/\bpath = "([^"]+)"/g)) {
    const target = posix.join(posix.dirname(file), relative, "Cargo.toml");
    if (crates.includes(target) && isSustainableUse(target)) {
      failures.push(`${file} is MIT and has a path dependency on ${target}, which is Sustainable Use.`);
    }
  }
}

// Module roots.
for (const file of tracked) {
  if (posix.basename(file) !== "telo.yaml") continue;
  if (!beneath(file, MANIFEST_DIRECTORIES) || NOT_A_MODULE_ROOT.test(file)) continue;
  const moduleDoc = read(file).split(/^---\s*$/m)[0];
  const license = moduleDoc.match(/^  license: *(.*?)\s*$/m)?.[1];
  if (license !== "MIT") {
    failures.push(`${file} declares ${license ? `license: ${license}` : "no license"}; a module root declares license: MIT.`);
  }
  if (!existsSync(join(repoRoot, posix.dirname(file), "LICENSE"))) {
    failures.push(`${posix.dirname(file)}/ is a module root with no LICENSE; its artifact would carry no license text.`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`✗ ${failure}`);
  console.error(`\n${failures.length} license ${failures.length === 1 ? "problem" : "problems"}.`);
  process.exit(1);
}
console.log(
  `licenses ok — ${packages.size} packages, ${crates.length} crates, ${mitDirectories.length} MIT and ${sustainableUseDirectories.length} Sustainable Use directories.`,
);
