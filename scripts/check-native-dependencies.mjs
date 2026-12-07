#!/usr/bin/env node
/**
 * The native dependencies of the programs built for glibc, musl, Windows and macOS.
 *
 * Each is one static executable whose only C is listed here, and whose one crypto
 * library is aws-lc: a second one, or a crate that begins to compile C, arrives
 * with an ordinary dependency update and is noticed by nobody. Fails when, in a
 * program's tree for either target, a crate that is not listed compiles or links
 * native code, or a refused one is there at all.
 */

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Each program, and the crates of its tree that may compile C. */
const PROGRAMS = {
  "telo-control-plane": ["aws-lc-sys", "libsqlite3-sys"],
  "telo-agent": ["aws-lc-sys"],
  "telo-sessions": ["aws-lc-sys"],
  "telo-router": [],
  "telo-studio-server": ["aws-lc-sys", "libsqlite3-sys"],
};

const TARGETS = [
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
  "x86_64-unknown-linux-musl",
  "aarch64-unknown-linux-musl",
  "x86_64-pc-windows-msvc",
  "aarch64-pc-windows-msvc",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
];

/** Other crypto and TLS libraries, and the pure-Rust signature, key-agreement and cipher crates that
 *  would be a second one. A digest crate a protocol crate brings (a WebSocket's SHA-1) is not refused. */
const REFUSED = new RegExp(
  "^(ring|openssl|openssl-sys|openssl-src|boring|boring-sys|native-tls|mbedtls.*|aws-lc-fips-sys" +
    "|p256|p384|p521|k256|ecdsa|elliptic-curve|rsa|ed25519-dalek|x25519-dalek|aes-gcm|chacha20poly1305)$",
);

/** Refused crates a program already carries, through `telorun-release-signature`. Nothing else may join the list. */
const EXEMPT = {
  "telo-control-plane": ["ed25519-dalek"],
  "telo-agent": ["ed25519-dalek"],
  "telo-studio-server": ["ed25519-dalek"],
};

/** Declares `links` to hand its build's metadata on, and compiles nothing: what it stands on is listed. */
const METADATA_ONLY = new Set(["aws-lc-rs"]);

/** What a build script compiles or finds native code with. */
const COMPILERS = new Set(["autotools", "bindgen", "cc", "cmake", "cxx-build", "nasm-rs", "pkg-config", "system-deps", "vcpkg"]);

const cargo = (...args) => execFileSync("cargo", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });

/** The crates linked into a program, as `name version`. */
function tree(program, target) {
  const listed = cargo("tree", "--locked", "-p", program, "--target", target, "-e", "normal", "--prefix", "none", "-f", "{p}", "--no-dedupe");
  return new Set(listed.split("\n").filter(Boolean).map((line) => line.split(" ").slice(0, 2).join(" ")));
}

const problems = [];
for (const target of TARGETS) {
  const { packages, resolve } = JSON.parse(cargo("metadata", "--locked", "--format-version", "1", "--filter-platform", target));
  const nodes = new Map(resolve.nodes.map((node) => [node.id, node]));
  const nameOf = new Map(packages.map(({ id, name }) => [id, name]));
  for (const [program, allowed] of Object.entries(PROGRAMS)) {
    const linked = tree(program, target);
    for (const { id, name, version, links } of packages) {
      if (!linked.has(`${name} v${version}`)) continue;
      const compilers = (nodes.get(id)?.deps ?? [])
        .filter(({ dep_kinds }) => dep_kinds.some(({ kind }) => kind === "build"))
        .map(({ pkg }) => nameOf.get(pkg))
        .filter((dependency) => COMPILERS.has(dependency));
      if (REFUSED.test(name)) {
        if (!(EXEMPT[program] ?? []).includes(name)) problems.push(`${program} (${target}): ${name} ${version} is refused; aws-lc is the one crypto library`);
      } else if ((compilers.length > 0 || (links && !METADATA_ONLY.has(name))) && !allowed.includes(name)) {
        problems.push(`${program} (${target}): ${name} ${version} brings native code (${links ? `links ${links}` : `its build uses ${compilers.join(", ")}`}) and is not listed`);
      }
    }
    for (const name of allowed) {
      if (![...linked].some((entry) => entry.startsWith(`${name} `))) problems.push(`${program} (${target}): ${name} is listed and not in the tree`);
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`The native dependencies of ${Object.keys(PROGRAMS).join(", ")} are the ones listed, on ${TARGETS.join(" and ")}.`);
