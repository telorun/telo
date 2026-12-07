#!/usr/bin/env node
// The programs a control-plane release carries for the native agent, made from the tree's pins: the agent's
// executables built for each architecture, and the proxy's and the certificate client's archives of
// `apps/agent/upstream-archives.json` fetched unmodified and held to the SHA-256 pinned there, with a
// `checksums.txt` listing every one of them (`sha256sum -c` reads it).
//
// Usage: node scripts/agent-release-files.mjs --version <v> --executables <dir> --out <dir>
//        `<dir>` holds `telo-agent-<v>-linux-amd64` and `telo-agent-<v>-linux-arm64`.

import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./version-line.mjs";

export const ARCHITECTURES = ["amd64", "arm64"];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The pinned archives, each held to the tag `upstream-releases.json` pins for its role, so one moves with the other. */
export function pinnedArchives(read = (file) => readFileSync(join(ROOT, file), "utf8")) {
  const archives = JSON.parse(read("apps/agent/upstream-archives.json")).archives;
  const images = JSON.parse(read("apps/agent/upstream-releases.json")).images;
  for (const archive of archives) {
    const image = images.find((candidate) => candidate.role === archive.role);
    if (!image || image.tag !== archive.tag) {
      throw new Error(`upstream-archives.json pins ${archive.role} ${archive.tag}, and upstream-releases.json ${image?.tag ?? "none"}: pin the archives of the same release.`);
    }
    for (const arch of ARCHITECTURES) {
      if (!archive.files.some((file) => file.arch === arch)) throw new Error(`upstream-archives.json pins no ${archive.role} for linux/${arch}.`);
    }
  }
  return archives;
}

/** `checksums.txt`: one `<sha256>  <name>` line per file, in name order. */
export function checksumsOf(files) {
  return `${[...files].sort((a, b) => (a.name < b.name ? -1 : 1)).map(({ name, bytes }) => `${sha256(bytes)}  ${name}`).join("\n")}\n`;
}

/** An archive's bytes, held to its pin. */
export function held(archive, file, bytes) {
  if (sha256(bytes) !== file.sha256) throw new Error(`${file.name} of ${archive.source} is not the file pinned in upstream-archives.json.`);
  return bytes;
}

async function fetched(archive, file) {
  const answer = await fetch(`${archive.source}/${file.name}`);
  if (!answer.ok) throw new Error(`${archive.source}/${file.name} answered ${answer.status}.`);
  return held(archive, file, Buffer.from(await answer.arrayBuffer()));
}

function argument(args, name) {
  const at = args.indexOf(`--${name}`);
  const value = at === -1 ? undefined : args[at + 1];
  if (!value) throw new Error(`--${name} is required.`);
  return value;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const args = process.argv.slice(2);
    const [version, executables, out] = [argument(args, "version"), argument(args, "executables"), argument(args, "out")];
    mkdirSync(out, { recursive: true });
    const files = [];
    for (const arch of ARCHITECTURES) {
      const name = `telo-agent-${version}-linux-${arch}`;
      copyFileSync(join(executables, name), join(out, name));
      files.push({ name, bytes: readFileSync(join(out, name)) });
    }
    for (const archive of pinnedArchives()) {
      for (const file of archive.files) {
        const bytes = await fetched(archive, file);
        writeFileSync(join(out, file.name), bytes);
        files.push({ name: file.name, bytes });
      }
    }
    writeFileSync(join(out, "checksums.txt"), checksumsOf(files));
    console.log(`agent-release-files: ${files.length} programs and checksums.txt of ${version}.`);
  } catch (error) {
    console.error(`::error::agent-release-files: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
