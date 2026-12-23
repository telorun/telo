#!/usr/bin/env node
/**
 * The license check.
 *
 * Everything is MIT: the root `LICENSE` is the MIT text, and what ships carries
 * a copy of it. Fails when:
 *
 * - a `LICENSE` holding the root's copyright line is not the root's text;
 * - a published npm package ships no `LICENSE`: none beside its `package.json`
 *   and none its `prepack` copies in from an existing file;
 * - a package or crate declares anything but MIT, or no license;
 * - a module root has no `LICENSE`, or its module doc does not declare
 *   `license: MIT`.
 *
 * Any other `LICENSE` is a third-party component's own text and is left alone.
 * A module root is a `telo.yaml` beneath a manifest directory, outside `tests/`,
 * `__fixtures__/` and `example/`: an artifact is cut from that directory, so the
 * text has to sit inside it. Test, fixture and example manifests declare nothing.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The directories whose `telo.yaml` files are module roots. */
const MANIFEST_DIRECTORIES = ["modules", "blueprints", "apps/hub"];

const NOT_A_MODULE_ROOT = /(^|\/)(tests|__fixtures__|example)\//;
const NOT_A_PACKAGE = /(^|\/)(tests|__fixtures__)\//;

const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: repoRoot,
  encoding: "utf8",
  maxBuffer: 1 << 28,
})
  .split("\n")
  .filter((file) => file && existsSync(join(repoRoot, file)));

const read = (file) => readFileSync(join(repoRoot, file), "utf8");
const failures = [];

const mitText = read("LICENSE");
const copyright = mitText.split("\n").find((line) => line.startsWith("Copyright"));
if (!mitText.startsWith("MIT License\n") || copyright === undefined) {
  console.error("✗ LICENSE is not the MIT text with a Copyright line.");
  process.exit(1);
}

// Every copy of our license is the root's text.
const licenses = tracked.filter((file) => posix.basename(file) === "LICENSE" && file !== "LICENSE");
for (const file of licenses) {
  const text = read(file);
  if (text.includes(copyright) && text !== mitText) failures.push(`${file} is not the text of the root LICENSE.`);
}

const beneath = (file, directories) => directories.some((dir) => file.startsWith(`${dir}/`));

// npm packages.
const packages = new Map();
for (const file of tracked) {
  if (posix.basename(file) !== "package.json" || NOT_A_PACKAGE.test(file)) continue;
  const pkg = JSON.parse(read(file));
  if (typeof pkg.name === "string") packages.set(pkg.name, { file, pkg });
}
for (const { file, pkg } of packages.values()) {
  if (pkg.license !== "MIT") {
    failures.push(`${file} declares ${JSON.stringify(pkg.license)}; it must declare "MIT".`);
  }
  if (pkg.private === true) continue;
  const dir = posix.dirname(file);
  if (existsSync(join(repoRoot, dir, "LICENSE"))) continue;
  const copied = [...(pkg.scripts?.prepack ?? "").matchAll(/\bcp (\S*LICENSE) \S/g)].map((m) => m[1]);
  if (copied.length === 0) {
    failures.push(`${file} is published with no LICENSE; add one beside it or copy one in its prepack.`);
  }
  for (const source of copied) {
    if (!existsSync(join(repoRoot, dir, source))) {
      failures.push(`${file} copies ${source} in its prepack, which does not exist.`);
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
  if (!license) {
    failures.push(`${file} declares no license; a crate names "MIT".`);
  } else if (license !== "MIT") {
    failures.push(`${file} is MIT and must declare license = "MIT".`);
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
  `licenses ok — ${packages.size} packages, ${crates.length} crates, ${licenses.length + 1} license files.`,
);
