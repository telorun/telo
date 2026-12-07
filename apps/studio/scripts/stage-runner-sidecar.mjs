#!/usr/bin/env node
/**
 * Stage the `telo-studio-server` sidecar this Studio build ships.
 *
 *   node scripts/stage-runner-sidecar.mjs [--triple <rust target triple>]
 *                                         [--from <executable>] [--if-missing]
 *
 * Studio's desktop build runs the whole Telo stack on the user's computer through
 * `telo-studio-server`, and WHICH server (and the telo it bundles) must not be a
 * property of the machine it lands on — so the editor carries one: the published release of this commit's
 * server version in a release build, else built from this checkout. This puts it where Tauri's `externalBin`
 * expects it: `src-tauri/binaries/telo-studio-server-<triple>`, copied beside the
 * application binary at bundle time and resolved from there at runtime.
 *
 * The executable is `--from <file>` (or `TELO_STUDIO_SERVER_EXECUTABLE`) — a release
 * build of the server for this target, which embeds its telo release, Caddy, router
 * and Studio's web build — else it is built here with `cargo build --release -p
 * telo-studio-server`, which embeds what the `TELO_STUDIO_SERVER_*` and
 * `TELO_CONTROL_PLANE_STUDIO` variables name (apps/studio-server/README.md, Building
 * it); a build that embeds none refuses to start (`bundle_missing`).
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const STUDIO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(STUDIO_DIR, "..", "..");
const BINARIES_DIR = path.join(STUDIO_DIR, "src-tauri", "binaries");
const SIDECAR = "telo-studio-server";

function parseArgs(argv) {
  const args = { ifMissing: false, from: process.env.TELO_STUDIO_SERVER_EXECUTABLE };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--triple") args.triple = argv[++i];
    else if (argv[i] === "--from") args.from = argv[++i];
    else if (argv[i] === "--if-missing") args.ifMissing = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return args;
}

/** The triple `rustc` itself reports, which is the one Tauri will look for. */
function hostTriple() {
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const match = out.match(/^host:\s*(\S+)$/m);
  if (!match) throw new Error("could not read the host target triple from `rustc -vV`");
  return match[1];
}

/** Sidecars already staged in this checkout, by file name. */
function staged() {
  if (!fs.existsSync(BINARIES_DIR)) return [];
  return fs.readdirSync(BINARIES_DIR).filter((name) => name.startsWith(`${SIDECAR}-`));
}

/** A staged sidecar with the version it reports, so a stale one is visible
 *  rather than inferred. Only the host's binary can be asked; a cross-built one
 *  is described by when it was staged. */
function describeStaged(name) {
  const file = path.join(BINARIES_DIR, name);
  try {
    const version = execFileSync(file, ["version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return `${name} (${version})`;
  } catch {
    return `${name} (staged ${fs.statSync(file).mtime.toISOString()})`;
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const triple = args.triple ?? hostTriple();
  const exe = triple.includes("windows") ? ".exe" : "";
  const destination = path.join(BINARIES_DIR, `${SIDECAR}-${triple}${exe}`);
  // `--if-missing` is the hook the dev and build commands run, and it asks
  // whether ANY sidecar is staged — not whether this host's is. What it cannot do
  // is tell whether the staged binary is the CURRENT one, so it says what it found
  // instead of implying it is fresh.
  const already = staged();
  if (args.ifMissing && already.length > 0) {
    process.stderr.write(
      `telo-studio-server sidecar already staged: ${already.map(describeStaged).join(", ")}\n` +
        `Run \`pnpm stage:runner\` to stage it again from the current source.\n`,
    );
    return;
  }

  let built = args.from;
  if (!built) {
    execFileSync("cargo", ["build", "--release", "-p", "telo-studio-server", "--target", triple], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
    built = path.join(REPO_ROOT, "target", triple, "release", `${SIDECAR}${exe}`);
  }
  if (!fs.existsSync(built)) {
    throw new Error(`no telo-studio-server executable at ${built}`);
  }
  fs.mkdirSync(BINARIES_DIR, { recursive: true });
  fs.copyFileSync(built, destination);
  if (!exe) fs.chmodSync(destination, 0o755);
  process.stderr.write(`staged telo-studio-server for ${triple} at ${destination}\n`);
}

main();
