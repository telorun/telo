#!/usr/bin/env node
/**
 * Build the standalone `telo` executable for one target.
 *
 * The output is Node's own single-executable format: the whole CLI bundled to
 * one script, injected into an official Node runtime together with esbuild's
 * executable as an embedded asset. A machine running it needs no Node.js, no
 * package manager and no `node_modules`.
 *
 *   node scripts/build-standalone.mjs [--target <os>-<arch>[-musl]] [--out <dir>]
 *                                     [--node-version <v>] [--runtime <file>] [--keep-staging]
 *                                     [--entry <file>] [--name <output name>]
 *                                     [--bake <name>=<value>] [--asset <name>=<file>]
 *                                     [--metafile <file>] [--bundle-only]
 *
 * `--entry` is the outer entry the single-file executable starts (default: the
 * CLI's own standalone entry, `dist/standalone/entry.js`) and `--name` the
 * executable's file name without extension (default `telo`), so another package
 * builds its own single-file executable with this one recipe. An entry that
 * starts a payload as its application declares it with `declareCarrierEntry`
 * (`dist/package/carrier-entry.js`); an executable built from any other entry is
 * the carrier for no platform. `--bake` adds a named version the bundle reads from
 * `__TELO_BAKED_VERSIONS__`, `--asset` embeds a file beside esbuild's executable
 * (read with `node:sea`'s `getRawAsset`), and `--metafile` writes esbuild's
 * metafile of the bundle — with `--bundle-only`, the build stops there, which is
 * how a package learns what its executable would hold before it builds it.
 *
 * With no `--target` it builds for the host, reusing the running Node binary
 * instead of downloading one, which is what makes a local build fast.
 *
 * `--runtime` injects into the given Node runtime instead. A musl target takes
 * nothing else: its runtime is the one `scripts/build-musl-runtime.mjs` compiles,
 * which names musl's libc alone, so the executable starts on a bare musl system.
 *
 * The bundle is `cli-bundle.mjs`'s, the recipe of the installed CLI's own script,
 * from the built `dist` of the packages it inlines. Two things are this build's:
 *
 *  - **Everything a binary has no `package.json` to answer is baked**, beside the
 *    cache-key versions that recipe asks for.
 *  - **esbuild's JavaScript API is inlined**, so a source build works with only
 *    the embedded executable unpacked beside it, and the license notices of what
 *    the bundle inlines are the embedded asset `LEGAL.txt`.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BUNDLE_NOTICES_SUFFIX } from "../../../kernel/nodejs/src/controller-loaders/bundle-notices.ts";
import { readZipEntry, zipEntryNames } from "../src/package/zip.ts";
import { elfInjectionDamage, injectSeaBlob } from "../src/standalone/elf-sea-injection.ts";
import { bundleCli, cacheKeyVersions, CLI_DIR, REPO_ROOT } from "./cli-bundle.mjs";

/** The build that IS the release, which the release workflow makes. */
const RELEASE_BUILD = process.env.TELO_RELEASE_BUILD === "1";

/**
 * The Node runtime every binary carries, whatever built it — read from the CLI's
 * own source of truth, which `telo package` reads too.
 *
 * Taking the building machine's own version instead made the artifact a
 * property of the runner: a runner defaulting to Node 22 asked nodejs.org for
 * `node-v22.x-linux-x64-musl.tar.gz`, which does not exist — official musl
 * builds begin at 24 — and two targets released on the same day could ship
 * different runtimes. Stating it in ONE place is the same argument one level
 * out: the build injects the runtime and the packager warms native layers for
 * its ABI, and two copies of that pair drift into a packaged app that cannot
 * open its own addons. `--node-version` overrides for a one-off.
 */
const { CARRIER_NODE_VERSION: NODE_RUNTIME_VERSION, CARRIER_NODE_ABI } = await import(
  pathToFileURL(path.join(CLI_DIR, "dist", "carrier-runtime.js")).href
);

/**
 * Every target a `telo` executable is built for, named in **Telo's own platform
 * vocabulary** — `<os>-<arch>[-<libc>]`, the tokens a `native:` entry, a
 * platform-qualified controller PURL and `telo install --platform` already use.
 * Node's own spelling (`linux-x64`, `win32-x64`) is a second vocabulary for the
 * same axis, and these names end up in permanent download URLs.
 *
 * `nodeFile` names the official runtime downloaded for the target. The musl
 * targets have none: every runtime nodejs.org publishes for musl names
 * `libstdc++` or `libgcc_s`, which a bare musl system lacks, so theirs is
 * compiled (`build-musl-runtime.mjs`) and passed as `--runtime`.
 */
const TARGETS = {
  "linux-amd64-gnu": { nodeFile: "linux-x64", esbuild: "@esbuild/linux-x64", exe: "" },
  "linux-amd64-musl": { nodeFile: null, esbuild: "@esbuild/linux-x64", exe: "" },
  "linux-arm64-gnu": { nodeFile: "linux-arm64", esbuild: "@esbuild/linux-arm64", exe: "" },
  "linux-arm64-musl": { nodeFile: null, esbuild: "@esbuild/linux-arm64", exe: "" },
  "darwin-amd64": { nodeFile: "darwin-x64", esbuild: "@esbuild/darwin-x64", exe: "" },
  "darwin-arm64": { nodeFile: "darwin-arm64", esbuild: "@esbuild/darwin-arm64", exe: "" },
  "windows-amd64": { nodeFile: "win-x64", esbuild: "@esbuild/win32-x64", exe: ".exe" },
  "windows-arm64": { nodeFile: "win-arm64", esbuild: "@esbuild/win32-arm64", exe: ".exe" },
};

function parseArgs(argv) {
  const args = {
    target: hostTarget(),
    out: path.join(CLI_DIR, "dist-standalone"),
    keepStaging: false,
    entry: path.join(CLI_DIR, "dist", "standalone", "entry.js"),
    name: "telo",
    bake: {},
    assets: {},
    bundleOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target") args.target = argv[++i];
    else if (argv[i] === "--out") args.out = path.resolve(argv[++i]);
    else if (argv[i] === "--node-version") args.nodeVersion = argv[++i];
    else if (argv[i] === "--runtime") args.runtime = path.resolve(argv[++i]);
    else if (argv[i] === "--entry") args.entry = path.resolve(argv[++i]);
    else if (argv[i] === "--name") args.name = argv[++i];
    else if (argv[i] === "--keep-staging") args.keepStaging = true;
    else if (argv[i] === "--bundle-only") args.bundleOnly = true;
    else if (argv[i] === "--metafile") args.metafile = path.resolve(argv[++i]);
    else if (argv[i] === "--bake") Object.assign(args.bake, keyValue("--bake", argv[++i], (v) => v));
    else if (argv[i] === "--asset") Object.assign(args.assets, keyValue("--asset", argv[++i], (v) => path.resolve(v)));
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(args.name)) throw new Error(`invalid --name: ${args.name}`);
  if (!TARGETS[args.target]) {
    throw new Error(
      `unsupported target "${args.target}". Supported: ${Object.keys(TARGETS).join(", ")}`,
    );
  }
  if (args.runtime !== undefined && args.nodeVersion !== undefined) {
    throw new Error("--runtime and --node-version both choose the runtime; pass one");
  }
  if (TARGETS[args.target].nodeFile === null && args.runtime === undefined && !args.bundleOnly) {
    throw new Error(
      `${args.target} has no downloadable runtime that starts on a bare musl system: build one on a ` +
        `${args.target.replace(/-musl$/, "").replace("-", "/")} machine with scripts/build-musl-runtime.mjs and pass it as --runtime`,
    );
  }
  return args;
}

/** `name=value`, split at the first `=`. */
function keyValue(flag, text, value) {
  const at = text?.indexOf("=") ?? -1;
  if (at <= 0) throw new Error(`${flag} takes <name>=<value>, got '${text}'`);
  return { [text.slice(0, at)]: value(text.slice(at + 1)) };
}

/** This machine, in the same vocabulary. */
function hostTarget() {
  const os = { linux: "linux", darwin: "darwin", win32: "windows" }[process.platform];
  const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
  if (!os || !arch) throw new Error(`no standalone target for ${process.platform}/${process.arch}`);
  const libc = os === "linux" ? (isMuslHost() ? "-musl" : "-gnu") : "";
  return `${os}-${arch}${libc}`;
}

/** Whether this Linux host is musl-based, read from the interpreter the running
 *  Node was linked against rather than from a distro name. */
function isMuslHost() {
  try {
    return execFileSync("ldd", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .toLowerCase()
      .includes("musl");
  } catch (err) {
    return /musl/i.test(String(err?.stderr ?? ""));
  }
}

/** The versions the caches are keyed by, and what else a binary has no `package.json`
 *  to answer. */
async function bakedVersions() {
  const read = (relative) =>
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relative), "utf8")).version;
  // esbuild belongs to the kernel, not to this package, so it is resolved the way
  // the kernel resolves it — anchored at the kernel's own manifest. Under pnpm a
  // dependency of a sibling package is not reachable from here by name.
  const fromKernel = createRequire(path.join(REPO_ROOT, "kernel", "nodejs", "package.json"));
  const dep = (name) =>
    JSON.parse(fs.readFileSync(fromKernel.resolve(`${name}/package.json`), "utf8")).version;
  return {
    "@telorun/cli": read("cli/nodejs/package.json"),
    "@telorun/debug-ui": read("packages/debug-ui/package.json"),
    ...(await cacheKeyVersions()),
    // The executable this build embeds. The binary keys its unpacked copy on
    // this, so an upgrade unpacks its own rather than driving the previous
    // version's — esbuild refuses a host/binary version mismatch, which would
    // surface as a controller build failure with no mention of a stale file.
    esbuild: dep("esbuild"),
    "node-abi": CARRIER_NODE_ABI,
    // WHICH build this is, not which version. A version number is not an
    // identity for an unreleased tree, and `telo package` is the one place that
    // matters: it may download a carrier only when the CLI asking for it IS that
    // release. Set by the release workflow; absent here means a build of one's
    // own, which is allowed to be the carrier for its own platform and nothing
    // else.
    build: RELEASE_BUILD ? "release" : "local",
  };
}

/** The fuse the Node runtime carries, flipped when a blob is injected. */
const SEA_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

/**
 * postject, for Mach-O and PE. Its output is held and replayed only when the injection fails, so
 * the exit code decides what is a failure rather than a pattern over someone else's text.
 */
function injectWithPostject(output, blob, isMac) {
  const postjectArgs = [output, "NODE_SEA_BLOB", blob, "--sentinel-fuse", SEA_FUSE];
  if (isMac) postjectArgs.push("--macho-segment-name", "NODE_SEA");
  try {
    execFileSync(
      process.execPath,
      [createRequire(path.join(CLI_DIR, "package.json")).resolve("postject/dist/cli.js"), ...postjectArgs],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (err) {
    process.stderr.write(String(err?.stdout ?? ""));
    process.stderr.write(String(err?.stderr ?? ""));
    throw new Error(`postject could not inject NODE_SEA_BLOB into ${output}: ${err?.message ?? err}`);
  }
}

/**
 * The Node runtime to inject into: `--runtime` when given, else the official
 * build for the target, at the pinned version, downloaded and cached under the
 * staging dir.
 *
 * The running Node is reused only when it IS that build — same target, same
 * version. Reusing it whenever the target matched was how a macOS binary came
 * to be carved out of the runner's own signed-and-hardened Node, which
 * `codesign --remove-signature` then refused to strip.
 */
async function runtimeBinary(target, stagingDir, nodeVersion, runtime) {
  if (runtime !== undefined) {
    if (!fs.existsSync(runtime)) throw new Error(`--runtime ${runtime} does not exist`);
    return runtime;
  }
  const spec = TARGETS[target];
  const version = nodeVersion ?? NODE_RUNTIME_VERSION;
  if (target === hostTarget() && version === process.versions.node) {
    // The one place the build can SEE the runtime it injects: check the pair
    // rather than trusting a comment that they move together. A packaged app
    // warms its native layers for this ABI, so a wrong one is an app that cannot
    // open the addons travelling inside it.
    if (process.versions.modules !== CARRIER_NODE_ABI) {
      throw new Error(
        `carrier-runtime.ts says Node ${version} reports abi ${CARRIER_NODE_ABI}, but this ` +
          `Node ${process.versions.node} reports ${process.versions.modules}. Fix CARRIER_NODE_ABI.`,
      );
    }
    return process.execPath;
  }
  const isWindows = spec.exe === ".exe";
  const archive = isWindows
    ? `node-v${version}-${spec.nodeFile}.zip`
    : `node-v${version}-${spec.nodeFile}.tar.gz`;
  const url = `https://nodejs.org/dist/v${version}/${archive}`;
  const downloadDir = path.join(stagingDir, "runtime");
  fs.mkdirSync(downloadDir, { recursive: true });
  const archivePath = path.join(downloadDir, archive);
  if (!fs.existsSync(archivePath)) {
    process.stderr.write(`fetching ${url}\n`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`could not fetch ${url}: HTTP ${response.status}`);
    fs.writeFileSync(archivePath, Buffer.from(await response.arrayBuffer()));
  }
  const extractDir = path.join(downloadDir, target);
  fs.mkdirSync(extractDir, { recursive: true });
  if (isWindows) {
    // Read in-process: a Windows runner carries no `unzip`.
    const name = `node-v${version}-${spec.nodeFile}/node.exe`;
    const archiveBytes = fs.readFileSync(archivePath);
    const entry = readZipEntry(archiveBytes, name);
    if (!entry) throw new Error(`${archive} holds no ${name}; it holds ${zipEntryNames(archiveBytes).slice(0, 5).join(", ")}…`);
    const nodeExe = path.join(extractDir, name);
    fs.mkdirSync(path.dirname(nodeExe), { recursive: true });
    fs.writeFileSync(nodeExe, entry.contents);
    return nodeExe;
  }
  execFileSync("tar", ["xzf", archivePath, "-C", extractDir], { stdio: "inherit" });
  return path.join(extractDir, `node-v${version}-${spec.nodeFile}`, "bin", "node");
}

/**
 * esbuild's executable for the target.
 *
 * An install carries only the HOST's per-platform package, so every other
 * target's is fetched from the registry at the version the workspace resolved —
 * the build already downloads a Node runtime, and one npm tarball is the same
 * kind of fetch. The alternative was a workflow step naming each cross target,
 * which silently omitted two of the four and failed at the build.
 */
async function esbuildExecutable(target, stagingDir) {
  const pkg = TARGETS[target].esbuild;
  // Anchored at esbuild itself: its per-platform packages are optional
  // dependencies of esbuild, which under pnpm puts them in esbuild's own
  // directory rather than anywhere this script can reach by name.
  const fromKernel = createRequire(path.join(REPO_ROOT, "kernel", "nodejs", "package.json"));
  const fromEsbuild = createRequire(fromKernel.resolve("esbuild/package.json"));
  const version = JSON.parse(
    fs.readFileSync(fromKernel.resolve("esbuild/package.json"), "utf8"),
  ).version;

  let root;
  try {
    root = path.dirname(fromEsbuild.resolve(`${pkg}/package.json`));
  } catch {
    root = await fetchPackage(pkg, version, path.join(stagingDir, "esbuild"));
  }
  const candidates = [path.join(root, "bin", "esbuild"), path.join(root, "esbuild.exe")];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error(`${pkg}@${version} carries no esbuild executable`);
  fs.chmodSync(found, 0o755);
  return found;
}

/** Unpack one npm package into `dir`, returning the directory its files landed
 *  in. Tarball members are prefixed `package/`, which is stripped. */
async function fetchPackage(name, version, dir) {
  const target = path.join(dir, `${name.replace(/[@/]/g, "-")}-${version}`);
  if (fs.existsSync(target)) return target;
  const scope = name.startsWith("@") ? name.split("/")[1] : name;
  const url = `https://registry.npmjs.org/${name}/-/${scope}-${version}.tgz`;
  process.stderr.write(`fetching ${url}\n`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`could not fetch ${url}: HTTP ${response.status}`);
  fs.mkdirSync(target, { recursive: true });
  const archive = `${target}.tgz`;
  fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
  // Relative names from `dir`: GNU tar on a Windows runner reads `C:\…` as a remote host.
  execFileSync("tar", ["xzf", path.basename(archive), "-C", path.basename(target), "--strip-components=1"], {
    cwd: dir,
    stdio: "inherit",
  });
  return target;
}

const YOUNG_GENERATION_FLAG = "--max-semi-space-size=4";
// The first Node whose SEA config reads `execArgv`; an older one ignores the key and the executable would run without it.
const SEA_EXEC_ARGV_NODE = [24, 6];

function assertSeaExecArgv(version, what) {
  const [major, minor] = version.split(".").map(Number);
  const older = major < SEA_EXEC_ARGV_NODE[0] || (major === SEA_EXEC_ARGV_NODE[0] && minor < SEA_EXEC_ARGV_NODE[1]);
  if (older) throw new Error(`${what} is Node ${version}; a single-file executable bakes its young generation through the SEA config's execArgv, which Node ${SEA_EXEC_ARGV_NODE.join(".")} introduced.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const spec = TARGETS[args.target];
  const stagingDir = path.join(
    os.tmpdir(),
    args.name === "telo" ? `telo-standalone-${args.target}` : `telo-standalone-${args.name}-${args.target}`,
  );
  fs.mkdirSync(stagingDir, { recursive: true });
  fs.mkdirSync(args.out, { recursive: true });

  const versions = { ...(await bakedVersions()), ...args.bake };
  if (!fs.existsSync(args.entry)) throw new Error(`entry not found: ${args.entry}`);
  process.stderr.write(`building ${args.name} (telo ${versions["@telorun/cli"]}) for ${args.target}\n`);

  const { script, legal, metafile } = await bundleCli({
    entry: args.entry,
    outfile: path.join(stagingDir, `${args.name}.cjs`),
    versions,
    published: RELEASE_BUILD,
  });
  if (args.metafile !== undefined) {
    fs.mkdirSync(path.dirname(args.metafile), { recursive: true });
    fs.writeFileSync(args.metafile, JSON.stringify(metafile));
  }
  if (args.bundleOnly) return;
  const esbuildBin = await esbuildExecutable(args.target, stagingDir);
  const entryAssets = await browserEntryAssets(stagingDir);

  const seaConfig = path.join(stagingDir, "sea-config.json");
  const blob = path.join(stagingDir, `${args.name}.blob`);
  assertSeaExecArgv(process.versions.node, "the Node generating the blob");
  assertSeaExecArgv(args.nodeVersion ?? NODE_RUNTIME_VERSION, "the Node the executable is built on");
  fs.writeFileSync(
    seaConfig,
    `${JSON.stringify(
      {
        main: script,
        output: blob,
        disableExperimentalSEAWarning: true,
        // Node's default young generation costs ~120-145 MB resident. The flag is the same one the npm bin and
        // the image launcher apply; here it is baked in, so NODE_OPTIONS cannot override it.
        execArgv: [YOUNG_GENERATION_FLAG],
        assets: { esbuild: esbuildBin, ...(legal ? { "LEGAL.txt": legal } : {}), ...entryAssets, ...args.assets },
      },
      null,
      2,
    )}\n`,
  );
  execFileSync(process.execPath, ["--experimental-sea-config", seaConfig], { stdio: "inherit" });

  const output = path.join(args.out, `${args.name}${spec.exe}`);
  const runtime = await runtimeBinary(args.target, stagingDir, args.nodeVersion, args.runtime);
  const isMac = args.target.startsWith("darwin");

  if (args.target.startsWith("linux")) {
    // postject's ELF rewrite damages the dynamic symbols of some runtimes (src/standalone/elf-sea-injection.ts).
    const original = fs.readFileSync(runtime);
    const injected = injectSeaBlob(original, fs.readFileSync(blob), SEA_FUSE);
    const damage = elfInjectionDamage(original, injected);
    if (damage) throw new Error(`injecting NODE_SEA_BLOB into ${output} damaged it: ${damage}`);
    fs.writeFileSync(output, injected);
    fs.chmodSync(output, 0o755);
  } else {
    fs.copyFileSync(runtime, output);
    fs.chmodSync(output, 0o755);
    // macOS refuses to run a signed binary whose contents changed, so the signature comes off
    // before injection and an ad-hoc one goes back on after. Injecting first and signing second
    // is the only order that produces a runnable file.
    if (isMac) run("codesign", ["--remove-signature", output]);
    injectWithPostject(output, blob, isMac);
  }

  if (isMac) run("codesign", ["--sign", "-", output]);

  if (!args.keepStaging) for (const file of [script, `${script}${BUNDLE_NOTICES_SUFFIX}`]) fs.rmSync(file, { force: true });

  const size = fs.statSync(output).size;
  const digest = createHash("sha256").update(fs.readFileSync(output)).digest("hex");
  process.stderr.write(
    `${output}\n  ${(size / 1024 / 1024).toFixed(1)} MB\n  sha256:${digest}\n`,
  );
  fs.writeFileSync(`${output}.sha256`, `${digest}  ${path.basename(output)}\n`);
  // An executable this machine can run proves the flag took effect; a cross-built one cannot be asked.
  if (args.target === hostTarget()) {
    execFileSync(process.execPath, [fileURLToPath(new URL("./check-young-generation.mjs", import.meta.url)), "--baked", output], { stdio: "inherit" });
  }
}

/**
 * The browser entries the telo release ships, built from the workspace's sources
 * and embedded one file each as `browser-entry:<file name>` — what the
 * executable's provider unpacks (`src/browser-entries/`). The kernel owns the
 * build, so these are the bytes a checkout and the npm package serve.
 */
async function browserEntryAssets(stagingDir) {
  const { placeBuiltinBrowserEntries } = await import(
    pathToFileURL(path.join(REPO_ROOT, "kernel", "nodejs", "dist", "index.js")).href
  );
  const directory = path.join(stagingDir, "browser-entries");
  fs.rmSync(directory, { recursive: true, force: true });
  const placed = await placeBuiltinBrowserEntries(directory, path.join(stagingDir, "browser-cache"));
  return Object.fromEntries(placed.map((name) => [`browser-entry:${name}`, path.join(directory, name)]));
}

/** Run a command that only exists on one platform, reporting what was missing
 *  rather than an `ENOENT` naming a path nobody wrote. */
function run(command, commandArgs) {
  try {
    execFileSync(command, commandArgs, { stdio: "inherit" });
  } catch (err) {
    throw new Error(
      `"${command}" failed (${err?.message ?? err}). A macOS build needs Xcode's command line tools.`,
    );
  }
}

await main();
