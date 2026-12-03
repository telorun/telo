#!/usr/bin/env node
// Writes into `upstream-releases.json` the digest of each pinned image's index and of its platforms, as the
// registry serves them for the tag, and nothing else. `--check` compares instead and changes nothing.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../upstream-releases.json", import.meta.url);
const ACCEPT = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json";

async function index(repository, tag) {
  const [registry, ...rest] = repository.split("/");
  if (registry !== "docker.io") throw new Error(`${repository} is at no registry this script reads`);
  const name = rest.join("/");
  const scope = encodeURIComponent(`repository:${name}:pull`);
  const auth = await fetch(`https://auth.docker.io/token?service=registry.docker.io&scope=${scope}`);
  if (!auth.ok) throw new Error(`${repository}: the registry's token service answered ${auth.status}`);
  const { token } = await auth.json();
  const answer = await fetch(`https://registry-1.docker.io/v2/${name}/manifests/${tag}`, {
    headers: { accept: ACCEPT, authorization: `Bearer ${token}` },
  });
  if (!answer.ok) throw new Error(`${repository}:${tag}: the registry answered ${answer.status}`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  return { digest, manifests: JSON.parse(bytes.toString("utf8")).manifests };
}

async function pinned(image) {
  const { digest, manifests } = await index(image.repository, image.tag);
  const platforms = image.platforms.map((platform) => {
    const found = manifests.find(
      ({ platform: of }) => of?.os === platform.os && of?.architecture === platform.arch,
    );
    if (!found) throw new Error(`${image.repository}:${image.tag} has no ${platform.os}/${platform.arch}`);
    return { ...platform, digest: found.digest };
  });
  return { ...image, digest, platforms };
}

/** As it is written by hand: one line for each platform. */
function text(images) {
  const compact = (of) => `{ ${Object.entries(of).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(", ")} }`;
  const whole = JSON.stringify({ images: images.map((image) => ({ ...image, platforms: [] })) }, null, 2);
  let at = 0;
  return `${whole.replaceAll('"platforms": []', () => {
    const lines = images[at++].platforms.map((platform) => `        ${compact(platform)}`).join(",\n");
    return `"platforms": [\n${lines}\n      ]`;
  })}\n`;
}

const before = readFileSync(FILE, "utf8");
const images = await Promise.all(JSON.parse(before).images.map(pinned));
const after = text(images);
if (process.argv.includes("--check")) {
  if (after !== before) {
    console.error("upstream-releases.json is not what the registry serves: run apps/deploy-agent/scripts/pin-upstream-releases.mjs");
    process.exit(1);
  }
} else if (after !== before) {
  writeFileSync(FILE, after);
}
