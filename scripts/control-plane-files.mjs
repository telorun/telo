#!/usr/bin/env node
// The files a control-plane release publishes beside its images, made from the tree: the install
// files of `apps/control-plane/install/` and `apps/agent/install/` with the release's
// version and image digests in place of `@TELO_CONTROL_PLANE_VERSION@`,
// `@TELO_CONTROL_PLANE_IMAGE@` and `@TELO_AGENT_IMAGE@`, and `THIRD_PARTY_NOTICES`, made
// from `apps/agent/upstream-releases.json` (each image's `license` and `source`) and the
// upstream licence text kept beside it (`upstream-licenses/<role>.txt`).
//
// Usage: node scripts/control-plane-files.mjs --version <v> --control-plane-image <repository>@<digest>
//        --agent-image <repository>@<digest> --agent-files <dir> --out <dir>
//
// `--agent-files` holds what `agent-release-files.mjs` made: the native agent's executables, `checksums.txt` and the
// archives of the proxy and the certificate client. They are copied beside the install files, and `install.sh`
// carries the SHA-256 of `checksums.txt` and of `docker.sh`, so what it fetches is held to the signed release.

import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./version-line.mjs";

export const INSTALL_FILES = [
  { name: "control-plane.sh", source: "apps/control-plane/install/control-plane.sh", mode: 0o755 },
  { name: "compose.yaml", source: "apps/control-plane/install/compose.yaml", mode: 0o644 },
  { name: "telo-control-plane", source: "apps/control-plane/install/telo-control-plane", mode: 0o755 },
  { name: "docker.sh", source: "apps/agent/install/docker.sh", mode: 0o755 },
  { name: "install.sh", source: "apps/agent/install/install.sh", mode: 0o755 },
];
export const UPSTREAM_RELEASES = "apps/agent/upstream-releases.json";
/** Words a control plane writes in as it serves `install.sh`, so a release leaves them as they are. */
export const SERVE_TIME_WORDS = ["@TELO_CONTROL_PLANE_ADDRESS@", "@TELO_CONTROL_PLANE_CA@"];
const PINNED = /^[a-z0-9.-]+(?::\d+)?\/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$/;

/** `text` with the release's words in place; a word left over refuses the file. */
export function renderInstallFile(text, { version, controlPlaneImage, agentImage, agentChecksums, dockerScript }, name = "the file") {
  for (const [what, value] of [["--control-plane-image", controlPlaneImage], ["--agent-image", agentImage]]) {
    if (!PINNED.test(value ?? "")) throw new Error(`${what} ${value ?? ""} is not <registry>/<repository>@sha256:<digest>.`);
  }
  const rendered = text
    .replaceAll("@TELO_CONTROL_PLANE_VERSION@", version)
    .replaceAll("@TELO_CONTROL_PLANE_IMAGE@", controlPlaneImage)
    .replaceAll("@TELO_AGENT_IMAGE@", agentImage)
    .replaceAll("@TELO_AGENT_CHECKSUMS_SHA256@", agentChecksums ?? "@TELO_AGENT_CHECKSUMS_SHA256@")
    .replaceAll("@TELO_DOCKER_SCRIPT_SHA256@", dockerScript ?? "@TELO_DOCKER_SCRIPT_SHA256@");
  const left = /@TELO_[A-Z_]+@/g;
  let found;
  while ((found = left.exec(rendered)) && SERVE_TIME_WORDS.includes(found[0]));
  if (found) throw new Error(`${name} holds ${found[0]}, which no release renders.`);
  return rendered;
}

/** `THIRD_PARTY_NOTICES` of release `version`: each pinned upstream image, its digest, source and licence. */
export function thirdPartyNotices({ version, images, licenseText }) {
  const out = [
    `Telo control plane ${version}: third-party software`,
    "",
    "A machine running this release runs the images below, unmodified, each by the digest the",
    "signed release names. Each is listed with where its source is published and its licence.",
  ];
  for (const image of images) {
    if (!image.license || !image.source) throw new Error(`${image.repository} in ${UPSTREAM_RELEASES} names no license or source.`);
    const text = licenseText(image.role).replace(/\s+$/, "");
    out.push(
      "",
      "=".repeat(78),
      `${image.repository}:${image.tag} (${image.role})`,
      `Image:   ${image.repository}@${image.digest}`,
      ...image.platforms.map((platform) => `         ${platform.os}/${platform.arch} ${platform.digest}`),
      `Source:  ${image.source}`,
      `Licence: ${image.license}`,
      "=".repeat(78),
      "",
      text,
    );
  }
  return `${out.join("\n")}\n`;
}

/** The notices of the tree's pins. */
export function treeNotices(version, read = (file) => readFileSync(join(ROOT, file), "utf8")) {
  return thirdPartyNotices({
    version,
    images: JSON.parse(read(UPSTREAM_RELEASES)).images,
    licenseText: (role) => read(`apps/agent/upstream-licenses/${role}.txt`),
  });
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
    const values = {
      version: argument(args, "version"),
      controlPlaneImage: argument(args, "control-plane-image"),
      agentImage: argument(args, "agent-image"),
    };
    const out = argument(args, "out");
    const programs = argument(args, "agent-files");
    mkdirSync(out, { recursive: true });
    for (const name of readdirSync(programs)) copyFileSync(join(programs, name), join(out, name));
    const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
    values.agentChecksums = sha256(readFileSync(join(programs, "checksums.txt")));
    // `docker.sh` is rendered first: `install.sh` names the hash of what a control plane serves of it.
    for (const { name, source, mode } of [...INSTALL_FILES].sort((a, b) => (a.name === "install.sh") - (b.name === "install.sh"))) {
      if (name === "install.sh") values.dockerScript = sha256(readFileSync(join(out, "docker.sh")));
      writeFileSync(join(out, name), renderInstallFile(readFileSync(join(ROOT, source), "utf8"), values, source));
      chmodSync(join(out, name), mode);
    }
    writeFileSync(join(out, "THIRD_PARTY_NOTICES"), treeNotices(values.version));
    console.log(`control-plane-files: ${INSTALL_FILES.map((file) => file.name).join(", ")} and THIRD_PARTY_NOTICES of ${values.version}.`);
  } catch (error) {
    console.error(`::error::control-plane-files: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
