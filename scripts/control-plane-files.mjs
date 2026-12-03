#!/usr/bin/env node
// The files a control-plane release publishes beside its images, made from the tree: the install
// files of `apps/control-plane/install/` and `apps/deploy-agent/install/` with the release's
// version and image digests in place of `@TELO_CONTROL_PLANE_VERSION@`,
// `@TELO_CONTROL_PLANE_IMAGE@` and `@TELO_DEPLOY_AGENT_IMAGE@`, and `THIRD_PARTY_NOTICES`, made
// from `apps/deploy-agent/upstream-releases.json` (each image's `license` and `source`) and the
// upstream licence text kept beside it (`upstream-licenses/<role>.txt`).
//
// Usage: node scripts/control-plane-files.mjs --version <v> --control-plane-image <repository>@<digest>
//        --deploy-agent-image <repository>@<digest> --out <dir>

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./version-line.mjs";

export const INSTALL_FILES = [
  { name: "control-plane.sh", source: "apps/control-plane/install/control-plane.sh", mode: 0o755 },
  { name: "compose.yaml", source: "apps/control-plane/install/compose.yaml", mode: 0o644 },
  { name: "telo-control-plane", source: "apps/control-plane/install/telo-control-plane", mode: 0o755 },
  { name: "deploy-agent.sh", source: "apps/deploy-agent/install/deploy-agent.sh", mode: 0o755 },
];
export const UPSTREAM_RELEASES = "apps/deploy-agent/upstream-releases.json";
const PINNED = /^[a-z0-9.-]+(?::\d+)?\/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$/;

/** `text` with the release's words in place; a word left over refuses the file. */
export function renderInstallFile(text, { version, controlPlaneImage, deployAgentImage }, name = "the file") {
  for (const [what, value] of [["--control-plane-image", controlPlaneImage], ["--deploy-agent-image", deployAgentImage]]) {
    if (!PINNED.test(value ?? "")) throw new Error(`${what} ${value ?? ""} is not <registry>/<repository>@sha256:<digest>.`);
  }
  const rendered = text
    .replaceAll("@TELO_CONTROL_PLANE_VERSION@", version)
    .replaceAll("@TELO_CONTROL_PLANE_IMAGE@", controlPlaneImage)
    .replaceAll("@TELO_DEPLOY_AGENT_IMAGE@", deployAgentImage);
  const left = /@TELO_[A-Z_]+@/.exec(rendered);
  if (left) throw new Error(`${name} holds ${left[0]}, which no release renders.`);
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
    licenseText: (role) => read(`apps/deploy-agent/upstream-licenses/${role}.txt`),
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
      deployAgentImage: argument(args, "deploy-agent-image"),
    };
    const out = argument(args, "out");
    mkdirSync(out, { recursive: true });
    for (const { name, source, mode } of INSTALL_FILES) {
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
