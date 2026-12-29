#!/usr/bin/env node
/**
 * Build the `sqlite-interrupt` extension (`interrupt-extension/sqlite_interrupt.c`) for every
 * platform the module ships better-sqlite3 on.
 *
 *   node scripts/build-interrupt-extension.mjs --out <dir> [--platform <os>-<arch>[-<libc>]]... [--stage]
 *
 * For each platform writes `<dir>/sqlite-interrupt-v<version>-<platform>.tar.gz` holding the one
 * library, the shape `sources:` stages. `--stage` also puts each library where the module's
 * `native:` block reads it, for running from a checkout before a release holds it.
 *
 * Runs on Linux. Zig's C compiler, pinned by checksum, builds every platform on one machine; it
 * brings each platform's headers and stubs, and a floor for glibc and macOS. SQLite's headers are
 * the ones better-sqlite3 is built with. A Linux result that names a library beside its libc is
 * refused.
 *
 *   node scripts/build-interrupt-extension.mjs --check <library>
 *
 * loads one library into this Node's own SQLite and proves that it ends a statement at its limit,
 * never a later one, and that a connection closes in every state of its watchdog. A library that
 * ends nothing hangs here, so run it under a time limit.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { betterSqliteVersion, download, sha256, wrapperSource } from "./better-sqlite3-source.mjs";

const MODULE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(MODULE_DIR, "interrupt-extension", "sqlite_interrupt.c");

/** The extension's own version. A published build is never replaced: a change is a new version. */
const VERSION = "1.0.0";

/** The source VERSION was built from (`addon-release.test.ts` holds it to the file). */
const SOURCE_SHA256 = "7913e20b0c8d5788b8fddb656f83c61df5896b2594c85d2889533428037a1f5e";

/** The compiler, and the checksum of its archive per build machine, from ziglang.org's index. */
const ZIG = "0.17.1";
const ZIG_SHA256 = {
  x64: ["x86_64-linux", "3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a"],
  arm64: ["aarch64-linux", "a1546d5646eb184437918d6635ca6b762a0e889eac09cef720ee7a1ed3fe7795"],
};

const DYNAMIC_MUSL = () => ["-dynamic"];

/** Without the C runtime, so the file holds none of it; the headers are then named by hand. */
const WINDOWS = (zig) => ["-nostdlib", "-lkernel32", "-isystem", path.join(zig, "lib/libc/include/any-windows-any")];

/** Each platform: Zig's target, the library's name, and what the target needs beside the common flags. */
const PLATFORMS = {
  "linux-amd64-gnu": { target: "x86_64-linux-gnu.2.17", library: "sqlite_interrupt.so" },
  "linux-arm64-gnu": { target: "aarch64-linux-gnu.2.17", library: "sqlite_interrupt.so" },
  "linux-arm-gnu": { target: "arm-linux-gnueabihf.2.17", library: "sqlite_interrupt.so" },
  "linux-amd64-musl": { target: "x86_64-linux-musl", library: "sqlite_interrupt.so", flags: DYNAMIC_MUSL },
  "linux-arm64-musl": { target: "aarch64-linux-musl", library: "sqlite_interrupt.so", flags: DYNAMIC_MUSL },
  "linux-arm-musl": { target: "arm-linux-musleabihf", library: "sqlite_interrupt.so", flags: DYNAMIC_MUSL },
  "darwin-amd64": { target: "x86_64-macos.11.0", library: "sqlite_interrupt.dylib" },
  "darwin-arm64": { target: "aarch64-macos.11.0", library: "sqlite_interrupt.dylib" },
  "windows-amd64": { target: "x86_64-windows-gnu", library: "sqlite_interrupt.dll", flags: WINDOWS },
  "windows-arm64": { target: "aarch64-windows-gnu", library: "sqlite_interrupt.dll", flags: WINDOWS },
};

/** The libraries a Linux build may name, by libc. */
const LINUX_LIBRARIES = { gnu: ["libc.so.6", "libpthread.so.0"], musl: ["libc.so"] };

/** SQLite's result code for an interrupted statement. */
const SQLITE_INTERRUPT = 9;

function parseArgs(argv) {
  const args = { platforms: [], stage: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") args.out = path.resolve(argv[++i]);
    else if (argv[i] === "--platform") args.platforms.push(argv[++i]);
    else if (argv[i] === "--stage") args.stage = true;
    else if (argv[i] === "--check") args.check = path.resolve(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (args.check) return args;
  if (!args.out) throw new Error("--out <dir> is required");
  for (const platform of args.platforms) {
    if (!PLATFORMS[platform]) throw new Error(`--platform takes one of ${Object.keys(PLATFORMS).join(", ")}`);
  }
  if (!args.platforms.length) args.platforms = Object.keys(PLATFORMS);
  return args;
}

/** The compiler, unpacked once per version. */
async function zigDirectory(cache) {
  const build = ZIG_SHA256[process.arch];
  if (process.platform !== "linux" || !build) {
    throw new Error(`the extension builds on linux (x64, arm64); this is ${process.platform} ${process.arch}`);
  }
  const [host, expected] = build;
  const name = `zig-${host}-${ZIG}`;
  const directory = path.join(cache, name);
  if (fs.existsSync(directory)) return directory;
  const bytes = await download(`https://ziglang.org/download/${ZIG}/${name}.tar.xz`);
  if (sha256(bytes) !== expected) throw new Error(`${name}.tar.xz has sha256 ${sha256(bytes)}; expected ${expected}`);
  const staging = fs.mkdtempSync(path.join(cache, "zig-"));
  fs.writeFileSync(path.join(staging, "zig.tar.xz"), bytes);
  execFileSync("tar", ["xJf", "zig.tar.xz"], { cwd: staging });
  fs.renameSync(path.join(staging, name), directory);
  fs.rmSync(staging, { recursive: true });
  return directory;
}

/** `sqlite3.h` and `sqlite3ext.h`, from the pinned better-sqlite3 tarball. */
async function sqliteHeaders(cache) {
  const version = betterSqliteVersion();
  const directory = path.join(cache, `sqlite-headers-${version}`);
  fs.mkdirSync(directory, { recursive: true });
  const members = ["sqlite3.h", "sqlite3ext.h"].map((name) => `package/deps/sqlite3/${name}`);
  execFileSync("tar", ["xzf", await wrapperSource(version, cache), "-C", directory, "--strip-components=3", ...members]);
  return directory;
}

function assertLibraries(platform, library) {
  const [, , libc] = platform.split("-");
  if (!libc) return;
  const dynamic = execFileSync("readelf", ["-d", library], { encoding: "utf8" });
  const needed = [...dynamic.matchAll(/\(NEEDED\).*\[(.*)\]/g)].map((match) => match[1]);
  const extra = needed.filter((name) => !LINUX_LIBRARIES[libc].includes(name));
  if (extra.length) throw new Error(`${platform} names the libraries ${extra.join(", ")}; it may name its libc alone`);
}

function archiveOf(directory, member) {
  const tar = execFileSync(
    "tar",
    ["--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "-cf", "-", member],
    { cwd: directory },
  );
  return execFileSync("gzip", ["-n", "-9"], { input: tar });
}

async function build(args) {
  const cache = path.join(os.tmpdir(), "telo-sqlite-interrupt");
  const compilerCache = path.join(cache, "zig-cache");
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(args.out, { recursive: true });
  const zig = await zigDirectory(cache);
  const headers = await sqliteHeaders(cache);
  for (const platform of args.platforms) {
    const { target, library, flags } = PLATFORMS[platform];
    // The compiler writes here: linking for Windows leaves an import library beside its output.
    const staging = fs.mkdtempSync(path.join(cache, "build-"));
    execFileSync(
      path.join(zig, "zig"),
      [
        "cc", "-target", target, "-shared", "-fPIC", "-O2", "-s", "-fvisibility=hidden",
        // Without unwind tables, or 32-bit ARM links a stub of the compiler's own runtime.
        "-fno-unwind-tables", "-fno-asynchronous-unwind-tables",
        "-Wall", "-Wextra", "-Werror", "-I", headers, ...(flags?.(zig) ?? []),
        "-o", library, SOURCE,
      ],
      {
        cwd: staging,
        stdio: "inherit",
        env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: compilerCache, ZIG_LOCAL_CACHE_DIR: compilerCache },
      },
    );
    const built = path.join(staging, library);
    assertLibraries(platform, built);
    fs.chmodSync(built, platform.startsWith("windows-") ? 0o644 : 0o755);
    const archive = path.join(args.out, `sqlite-interrupt-v${VERSION}-${platform}.tar.gz`);
    fs.writeFileSync(archive, archiveOf(staging, library));
    if (args.stage) {
      const staged = path.join(MODULE_DIR, "native", platform, library);
      fs.mkdirSync(path.dirname(staged), { recursive: true });
      fs.copyFileSync(built, staged);
    }
    process.stderr.write(`${archive}\n  member ${library} sha256:${sha256(fs.readFileSync(built))}\n`);
    fs.rmSync(staging, { recursive: true });
  }
}

const ENDLESS = "WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v + 1 FROM n) SELECT count(*) FROM n";

/** How often the check arms a limit of a few milliseconds, and how many connections it closes. */
const SHORT_LIMITS = 3000;
const CONNECTIONS = 100;

/** Every so many short limits the statements after one run this long, over several of the
 *  watchdog's repeats: one that was not disarmed interrupts them. */
const LONG_AFTER = 100;
const LONG_AFTER_MS = 50;
const LONG = "WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v + 1 FROM n LIMIT 100000) SELECT count(*) FROM n";

/** Proves one library on this Node's own SQLite; see the header. */
async function check(library) {
  const { DatabaseSync } = await import("node:sqlite");
  const open = () => {
    const db = new DatabaseSync(":memory:", { allowExtension: true });
    db.loadExtension(library);
    /** Whether the statement was interrupted; any other failure is thrown. */
    const interrupted = (sql) => {
      try {
        db.prepare(sql).all();
        return false;
      } catch (error) {
        if (error.errcode !== SQLITE_INTERRUPT) throw error;
        return true;
      }
    };
    return { db, interrupted, disarm: () => { while (interrupted("SELECT telo_read_limit(NULL)")); } };
  };
  const must = (holds, what) => {
    if (!holds) throw new Error(`${library}: ${what}`);
  };

  const { db, interrupted, disarm } = open();
  disarm();
  must(!interrupted("SELECT 1"), "disarming before any limit interrupted a statement");

  const startedAt = performance.now();
  interrupted("SELECT telo_read_limit(200)");
  must(interrupted(ENDLESS), "an endless statement ended by itself");
  const elapsed = Math.round(performance.now() - startedAt);
  disarm();

  for (let i = 0; i < SHORT_LIMITS; i++) {
    interrupted(`SELECT telo_read_limit(${1 + (i % 3)})`);
    must(interrupted(ENDLESS), "an endless statement ended by itself");
    disarm();
    const until = performance.now() + (i % LONG_AFTER ? 0 : LONG_AFTER_MS);
    do {
      must(!interrupted(i % LONG_AFTER ? "SELECT 1" : LONG), "a disarmed limit interrupted a later statement");
    } while (performance.now() < until);
  }

  must(!interrupted("SELECT telo_read_limit(9223372036854775807)"), "the longest limit ended at once");
  must(!interrupted("SELECT 1"), "the longest limit ended at once");
  disarm();

  for (const refused of ["0", "-1", "'soon'"]) {
    let message;
    try {
      db.prepare(`SELECT telo_read_limit(${refused})`).all();
    } catch (error) {
      message = error.message;
    }
    must(message?.includes("at least 1 millisecond"), `a limit of ${refused} was not refused`);
  }
  db.close();

  // Closed unarmed, armed, and with the limit passed and still interrupting.
  for (let i = 0; i < CONNECTIONS; i++) {
    const connection = open();
    if (i % 2) connection.interrupted(`SELECT telo_read_limit(${i % 4 === 1 ? 60_000 : 1})`);
    connection.db.close();
  }
  process.stderr.write(
    `${library}: a 200ms limit ended an endless statement after ${elapsed}ms; ` +
      `${SHORT_LIMITS} short limits ended no later statement; ${CONNECTIONS} connections closed\n`,
  );
}

const args = parseArgs(process.argv.slice(2));
if (args.check) await check(args.check);
else await build(args);
