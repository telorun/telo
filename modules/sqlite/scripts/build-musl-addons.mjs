#!/usr/bin/env node
/**
 * Build better-sqlite3's addon for musl, with the C++ runtime linked in.
 *
 *   node scripts/build-musl-addons.mjs --out <dir> [--arch amd64|arm64|arm] [--abi 137|141]... [--jobs <n>]
 *
 * For each ABI writes `<dir>/better-sqlite3-v<version>-node-v<abi>-linuxmusl-<x64|arm64|arm>.tar.gz`
 * holding `build/Release/better_sqlite3.node`, the shape upstream's own prebuilds have, so
 * `sources:` stages it the same way. Upstream's musl addons name `libstdc++.so.6`, which a bare
 * musl system does not carry, so a native file on `libc: musl` is built here: in Alpine,
 * against Node's headers, with `-static-libstdc++ -static-libgcc`. The build refuses a result
 * that names any library but musl's libc.
 *
 * Runs on Linux with Docker. `--arch` defaults to the machine's own; another architecture needs
 * QEMU binfmt (`docker run --privileged tonistiigi/binfmt --install all`) or a machine of that
 * architecture.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The Alpine release the addons are compiled in, by digest: its musl is the one they link. */
const ALPINE = "alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2";

/** node-gyp, the build tool, pinned; Alpine's own `nodejs` and `npm` run it. */
const NODE_GYP = "11.5.0";

/** better-sqlite3 releases the script knows the registry's integrity of. A bump of the version in
 *  `nodejs/package.json` adds its `dist.integrity` here. */
const SOURCE_INTEGRITY = {
  "12.8.0": "sha512-RxD2Vd96sQDjQr20kdP+F+dK/1OUNiVOl200vKBZY8u0vTwysfolF6Hq+3ZK2+h8My9YvZhHsF+RSGZW2VYrPQ==",
};

/** The Node whose headers each ABI is built against. From 24.19 on, `node_object_wrap.h` removes a cleanup
 *  hook in `~ObjectWrap`, which aborts the process when the garbage collector frees a statement, so ABI 137
 *  stays on the last headers without it and the build refuses an addon that names the call. */
const NODE_FOR_ABI = { 137: "24.18.0", 141: "25.9.0" };

/** `--arch` -> [docker platform, node-gyp arch, upstream's name for it]. */
const ARCHES = {
  amd64: ["linux/amd64", "x64", "x64"],
  arm64: ["linux/arm64", "arm64", "arm64"],
  arm: ["linux/arm/v7", "arm", "arm"],
};

const HOST_ARCH = { x64: "amd64", arm64: "arm64", arm: "arm" }[process.arch];

function parseArgs(argv) {
  const args = { jobs: os.availableParallelism(), abis: [], arch: HOST_ARCH };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") args.out = path.resolve(argv[++i]);
    else if (argv[i] === "--arch") args.arch = argv[++i];
    else if (argv[i] === "--abi") args.abis.push(argv[++i]);
    else if (argv[i] === "--jobs") args.jobs = Number(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!args.out) throw new Error("--out <dir> is required");
  if (!ARCHES[args.arch]) throw new Error(`--arch takes one of ${Object.keys(ARCHES).join(", ")}`);
  if (!args.abis.length) args.abis = Object.keys(NODE_FOR_ABI);
  for (const abi of args.abis) if (!NODE_FOR_ABI[abi]) throw new Error(`--abi takes one of ${Object.keys(NODE_FOR_ABI).join(", ")}`);
  if (!Number.isInteger(args.jobs) || args.jobs < 1) throw new Error("--jobs takes a positive integer");
  return args;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A dropped connection or a 5xx is tried again, four attempts in all; the last failure is thrown. */
async function download(url) {
  for (let attempt = 1; ; attempt++) {
    process.stderr.write(`fetching ${url}\n`);
    try {
      const response = await fetch(url);
      if (response.status >= 500) throw new Error(`could not fetch ${url}: HTTP ${response.status}`);
      if (!response.ok) throw Object.assign(new Error(`could not fetch ${url}: HTTP ${response.status}`), { final: true });
      return Buffer.from(await response.arrayBuffer());
    } catch (err) {
      if (err.final || attempt === 4) throw err;
      process.stderr.write(`attempt ${attempt} failed (${err.message}); retrying\n`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
}

/** The version `nodejs/package.json` pins the bundled wrapper at: the addon is built from the same. */
function betterSqliteVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(MODULE_DIR, "nodejs", "package.json"), "utf8"));
  const version = pkg.dependencies?.["better-sqlite3"];
  if (!version) throw new Error("nodejs/package.json pins no better-sqlite3");
  return version;
}

/** The npm tarball, held to the integrity written above. */
async function wrapperSource(version, directory) {
  const integrity = SOURCE_INTEGRITY[version];
  if (!integrity) throw new Error(`better-sqlite3 ${version} has no integrity in SOURCE_INTEGRITY; add its registry dist.integrity`);
  const file = path.join(directory, `better-sqlite3-${version}.tgz`);
  const matches = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}` === integrity;
  if (!fs.existsSync(file) || !matches(fs.readFileSync(file))) {
    const bytes = await download(`https://registry.npmjs.org/better-sqlite3/-/better-sqlite3-${version}.tgz`);
    if (!matches(bytes)) throw new Error(`better-sqlite3-${version}.tgz does not match the integrity ${integrity}`);
    fs.writeFileSync(file, bytes);
  }
  return file;
}

/** A Node release's header tarball, held to nodejs.org's own checksum list. */
async function nodeHeaders(version, directory) {
  const name = `node-v${version}-headers.tar.gz`;
  const file = path.join(directory, name);
  const base = `https://nodejs.org/dist/v${version}`;
  const listed = (await download(`${base}/SHASUMS256.txt`))
    .toString("utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([, entry]) => entry === name)?.[0];
  if (!listed) throw new Error(`${base}/SHASUMS256.txt lists no ${name}`);
  if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) !== listed) fs.writeFileSync(file, await download(`${base}/${name}`));
  const actual = sha256(fs.readFileSync(file));
  if (actual !== listed) throw new Error(`${name} has sha256 ${actual}; ${base}/SHASUMS256.txt lists ${listed}`);
  return file;
}

/** What runs inside the container: build, then prove the result names musl's libc alone. */
const BUILD = `
set -eu
set -o pipefail
apk add --no-cache nodejs npm python3 make g++ binutils tar >/dev/null
npm install --global --no-audit --no-fund "node-gyp@$NODE_GYP" >/dev/null
mkdir /build /headers
tar xzf /source/wrapper.tgz -C /build
tar xzf /source/headers.tar.gz -C /headers
cd /build/package
export CFLAGS="-ffile-prefix-map=/build=. -ffile-prefix-map=/headers=."
export CXXFLAGS="$CFLAGS"
export LDFLAGS="-static-libstdc++ -static-libgcc"
node-gyp rebuild --release --arch="$GYP_ARCH" --nodedir="/headers/node-v$NODE" --jobs="$JOBS"
addon=build/Release/better_sqlite3.node
strip --strip-unneeded "$addon"
needed=$(readelf -d "$addon" | sed -n 's/.*(NEEDED).*\\[\\(.*\\)\\]/\\1/p' | tr '\\n' ' ')
case "$needed" in
  "libc.musl-"*".so.1 " | "libc.so ") ;;
  *) echo "the addon names the libraries $needed; it may name musl's libc alone" >&2; exit 1 ;;
esac
if readelf -Ws "$addon" | grep -q RemoveEnvironmentCleanupHook; then
  echo "the addon calls node::RemoveEnvironmentCleanupHook, which aborts during garbage collection; build against headers whose ~ObjectWrap does not" >&2
  exit 1
fi
# Alpine's own Node loads it when it is of this ABI.
if [ "$(node -p process.versions.modules)" = "$ABI" ]; then
  node -e "const db = new (require('./lib/database.js'))(':memory:', { nativeBinding: '$PWD/$addon' }); if (db.prepare('select 1 as v').get().v !== 1) process.exit(1)"
fi
mkdir -p /out/stage/build/Release
cp "$addon" /out/stage/build/Release/better_sqlite3.node
cd /out/stage
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - build | gzip -n -9 > "/out/$ARCHIVE"
cp build/Release/better_sqlite3.node "/out/$ARCHIVE.node"
rm -rf /out/stage
chown "$OWNER" "/out/$ARCHIVE" "/out/$ARCHIVE.node"
`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (process.platform !== "linux") throw new Error(`the musl addons build on linux with Docker; this is ${process.platform}`);
  const [platform, gypArch, upstreamArch] = ARCHES[args.arch];
  const version = betterSqliteVersion();
  const cache = path.join(os.tmpdir(), "telo-sqlite-musl-addons");
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(args.out, { recursive: true });
  const wrapper = await wrapperSource(version, cache);
  for (const abi of args.abis) {
    const node = NODE_FOR_ABI[abi];
    const headers = await nodeHeaders(node, cache);
    const archive = `better-sqlite3-v${version}-node-v${abi}-linuxmusl-${upstreamArch}.tar.gz`;
    process.stderr.write(`building better-sqlite3 ${version} for node-${abi} linux-${args.arch}-musl in ${ALPINE}\n`);
    execFileSync(
      "docker",
      [
        "run", "--rm", "--platform", platform,
        "-v", `${wrapper}:/source/wrapper.tgz:ro`,
        "-v", `${headers}:/source/headers.tar.gz:ro`,
        "-v", `${args.out}:/out`,
        "-e", `NODE_GYP=${NODE_GYP}`,
        "-e", `NODE=${node}`,
        "-e", `ABI=${abi}`,
        "-e", `GYP_ARCH=${gypArch}`,
        "-e", `JOBS=${args.jobs}`,
        "-e", `ARCHIVE=${archive}`,
        "-e", `OWNER=${process.getuid()}:${process.getgid()}`,
        ALPINE, "sh", "-c", BUILD,
      ],
      { stdio: "inherit" },
    );
    const output = path.join(args.out, archive);
    const addon = fs.readFileSync(`${output}.node`);
    fs.rmSync(`${output}.node`);
    process.stderr.write(`${output}\n  member sha256:${sha256(addon)}\n`);
  }
}

await main();
