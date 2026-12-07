#!/usr/bin/env node
/**
 * Build the Node runtime a musl `telo` executable is injected into.
 *
 *   node scripts/build-musl-runtime.mjs --out <dir> [--jobs <n>]
 *
 * Writes `<dir>/node`: Node at the carrier version (`src/carrier-runtime.ts`), compiled from
 * nodejs.org's source in Alpine with `--partly-static`, so libstdc++ and libgcc are linked in and
 * the only library it names is musl's libc. Every runtime nodejs.org publishes for musl names
 * `libstdc++` or `libgcc_s`, which a bare musl system carries neither of; a fully static one
 * could not `dlopen` a native controller. The build refuses a result that names any other library
 * or reports another version or ABI.
 *
 * Runs on Linux with Docker and builds for the machine's own architecture (amd64 or arm64), so
 * nothing is cross-compiled or emulated: arm64 builds on an arm64 machine.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const CLI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The Alpine release the runtime is compiled in, by digest: its musl (1.2.5, Alpine 3.20 and
 *  later) is the one the executable is linked against. */
const ALPINE = "alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2";

const ARCHES = { x64: "amd64", arm64: "arm64" };

const { CARRIER_NODE_VERSION, CARRIER_NODE_ABI } = await import(
  pathToFileURL(path.join(CLI_DIR, "dist", "carrier-runtime.js")).href
);

function parseArgs(argv) {
  const args = { jobs: os.availableParallelism() };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") args.out = path.resolve(argv[++i]);
    else if (argv[i] === "--jobs") args.jobs = Number(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!args.out) throw new Error("--out <dir> is required");
  if (!Number.isInteger(args.jobs) || args.jobs < 1) throw new Error("--jobs takes a positive integer");
  return args;
}

/** The source tarball of `version`, fetched once and held to nodejs.org's own checksum list. */
async function nodeSource(version, directory) {
  const name = `node-v${version}.tar.gz`;
  const file = path.join(directory, name);
  const base = `https://nodejs.org/dist/v${version}`;
  const sums = await download(`${base}/SHASUMS256.txt`);
  const listed = sums
    .toString("utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([, file]) => file === name)?.[0];
  if (!listed) throw new Error(`${base}/SHASUMS256.txt lists no ${name}`);
  if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) !== listed) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(file, await download(`${base}/${name}`));
  }
  const actual = sha256(fs.readFileSync(file));
  if (actual !== listed) throw new Error(`${name} has sha256 ${actual}; ${base}/SHASUMS256.txt lists ${listed}`);
  return file;
}

async function download(url) {
  process.stderr.write(`fetching ${url}\n`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`could not fetch ${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** What runs inside the container: build, then prove the result is the runtime asked for. */
const BUILD = `
set -eu
apk add --no-cache g++ make python3 linux-headers binutils >/dev/null
mkdir /build
tar xzf "/source/node-v$VERSION.tar.gz" -C /build
cd "/build/node-v$VERSION"
# postject finds where to inject through the PT_NOTE segment a build id gives.
LDFLAGS=-Wl,--build-id=sha1 ./configure --partly-static
make -j"$JOBS" V=
node=out/Release/node
needed=$(readelf -d "$node" | sed -n 's/.*(NEEDED).*\\[\\(.*\\)\\]/\\1/p' | tr '\\n' ' ')
case "$needed" in
  "libc.musl-"*".so.1 " | "libc.so ") ;;
  *) echo "the runtime names the libraries $needed; it may name musl's libc alone" >&2; exit 1 ;;
esac
[ "$("$node" -v)" = "v$VERSION" ] || { echo "the runtime reports $("$node" -v), not v$VERSION" >&2; exit 1; }
abi=$("$node" -p process.versions.modules)
[ "$abi" = "$ABI" ] || { echo "Node $VERSION reports abi $abi; carrier-runtime.ts says $ABI. Fix CARRIER_NODE_ABI." >&2; exit 1; }
cp "$node" /out/node
chown "$OWNER" /out/node
`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const arch = ARCHES[process.arch];
  if (process.platform !== "linux" || !arch) {
    throw new Error(`the musl runtime builds on linux amd64 or arm64, for that machine; this is ${process.platform}/${process.arch}`);
  }
  const version = CARRIER_NODE_VERSION;
  const source = await nodeSource(version, path.join(os.tmpdir(), "telo-musl-runtime"));
  fs.mkdirSync(args.out, { recursive: true });
  process.stderr.write(`building Node ${version} for linux-${arch}-musl in ${ALPINE}\n`);
  execFileSync(
    "docker",
    [
      "run", "--rm", "--platform", `linux/${arch}`,
      "-v", `${path.dirname(source)}:/source:ro`,
      "-v", `${args.out}:/out`,
      "-e", `VERSION=${version}`,
      "-e", `ABI=${CARRIER_NODE_ABI}`,
      "-e", `JOBS=${args.jobs}`,
      "-e", `OWNER=${process.getuid()}:${process.getgid()}`,
      ALPINE, "sh", "-c", BUILD,
    ],
    { stdio: "inherit" },
  );
  const output = path.join(args.out, "node");
  process.stderr.write(`${output}\n  sha256:${sha256(fs.readFileSync(output))}\n`);
}

await main();
