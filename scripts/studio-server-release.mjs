#!/usr/bin/env node
// The release of `telo-studio-server`, `apps/studio-server@<version>`: what each build embeds, the release's files,
// its notes and the telo.sh redirects to its installers.
//
//   prepare   lays down, for each of the eight targets (Linux on glibc and on musl), the telo executable (from the
//             pulled telo release's archive of that libc) and the Caddy executable (from the pinned archive, held to
//             its SHA-256), and the telo release's `release.dsse.json`: `<out>/<os>-<arch>[-<libc>]/{telo,caddy}[.exe]`
//             and `<out>/release.dsse.json`. The Linux Caddy pins are the agent's (`apps/agent/upstream-archives.json`),
//             one for both libcs (Caddy is static Go); the others `apps/studio-server/upstream-archives.json`; both
//             must pin one Caddy release.
//   files     the release's files: the eight executables, `studio.sh` and `studio.ps1` with the version and the
//             address of the release's files in place, and `checksums.txt` listing the executables (`sha256sum -c`
//             reads it).
//   notes     the release's body: the unit's changelog entries at the version.
//   redirect  moves `telo.sh/studio.sh` and `/studio.ps1` to the release's assets, by the rules of
//             `control-plane-release.mjs redirect` (a final only, only forward, one rule per file).
//
// Usage: node scripts/studio-server-release.mjs prepare --telo <dir> --telo-version <v> --out <dir>
//        node scripts/studio-server-release.mjs files --version <v> --executables <dir> --out <dir>
//        node scripts/studio-server-release.mjs notes --version <v>
//        CF_TOKEN=… CF_ZONE=… GH_TOKEN=… GITHUB_REPOSITORY=owner/repo
//          node scripts/studio-server-release.mjs redirect --version <v>

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checksumsOf, held } from "./agent-release-files.mjs";
import { redirectChanges, redirectMoves } from "./control-plane-release.mjs";
import { renderBody } from "./github-releases.mjs";
import { ROOT } from "./version-line.mjs";

export const UNIT = "apps/studio-server";
export const UNIT_TAG = `${UNIT}@`;
export const INSTALLERS = ["studio.sh", "studio.ps1"];
export const TARGETS = ["linux", "darwin", "windows"].flatMap((os) =>
  ["amd64", "arm64"].flatMap((arch) => (os === "linux" ? ["gnu", "musl"].map((libc) => ({ os, arch, libc })) : [{ os, arch }])),
);
const VERSION_WORD = "@TELO_STUDIO_SERVER_VERSION@";
const RELEASE_URL_WORD = "@TELO_STUDIO_SERVER_RELEASE_URL@";

export const tagOf = (version) => `${UNIT_TAG}${version}`;
/** Where the release's files are, as the installers download them. */
export const releaseUrlOf = (version) => `https://github.com/telorun/telo/releases/download/${tagOf(version)}`;
/** `<os>-<arch>`, and `-<libc>` on Linux: the name a build's inputs and executable carry. */
export const targetKey = ({ os, arch, libc }) => `${os}-${arch}${libc ? `-${libc}` : ""}`;
export const executableName = (version, target) => `telo-studio-server-${version}-${targetKey(target)}${target.os === "windows" ? ".exe" : ""}`;

/** The telo release's archive for a target: a Linux one is of the target's libc. */
export const teloArchiveName = (version, target) => `telo-${version}-${targetKey(target)}.${target.os === "windows" ? "zip" : "tar.gz"}`;

/** Every pinned Caddy archive by target, the Linux ones from the agent's pins: `Map<"os-arch", { archive, file }>`. */
export function caddyArchives(read = (file) => readFileSync(join(ROOT, file), "utf8")) {
  const own = JSON.parse(read("apps/studio-server/upstream-archives.json")).archives.find((archive) => archive.role === "caddy");
  const agent = JSON.parse(read("apps/agent/upstream-archives.json")).archives.find((archive) => archive.role === "deploy-proxy");
  if (!own || !agent) throw new Error("a Caddy pin is missing: apps/studio-server/upstream-archives.json or apps/agent/upstream-archives.json.");
  if (own.tag !== agent.tag) {
    throw new Error(`apps/studio-server/upstream-archives.json pins Caddy ${own.tag} and the agent's ${agent.tag}: pin one release.`);
  }
  const byTarget = new Map();
  for (const [archive, files] of [[agent, agent.files.map((file) => ({ ...file, os: "linux" }))], [own, own.files]]) {
    for (const file of files) byTarget.set(`${file.os}-${file.arch}`, { archive, file });
  }
  for (const { os, arch } of TARGETS) {
    if (!byTarget.has(`${os}-${arch}`)) throw new Error(`no Caddy archive is pinned for ${os}-${arch}.`);
  }
  return byTarget;
}

/** An installer with the version and the address of the release's files in place. */
export function renderInstaller(text, version, name) {
  for (const word of [VERSION_WORD, RELEASE_URL_WORD]) {
    if (!text.includes(word)) throw new Error(`${name} holds no ${word} to render.`);
  }
  const rendered = text.replaceAll(VERSION_WORD, version).replaceAll(RELEASE_URL_WORD, releaseUrlOf(version));
  const left = /@TELO_[A-Z_]+@/.exec(rendered);
  if (left) throw new Error(`${name} holds ${left[0]}, which no release renders.`);
  return rendered;
}

function argument(args, name) {
  const at = args.indexOf(`--${name}`);
  const value = at === -1 ? undefined : args[at + 1];
  if (!value) throw new Error(`--${name} is required.`);
  return value;
}

const extract = (archive, member, into) => {
  const windows = archive.endsWith(".zip");
  if (windows) execFileSync("unzip", ["-o", "-q", archive, member, "-d", into]);
  else execFileSync("tar", ["-xzf", archive, "-C", into, member]);
};

async function prepare(args) {
  const [telo, version, out] = [argument(args, "telo"), argument(args, "telo-version"), argument(args, "out")];
  const caddy = caddyArchives();
  mkdirSync(out, { recursive: true });
  copyFileSync(join(telo, "release.dsse.json"), join(out, "release.dsse.json"));
  const work = mkdtempSync(join(tmpdir(), "studio-server-"));
  for (const target of TARGETS) {
    const key = targetKey(target);
    const exe = target.os === "windows" ? ".exe" : "";
    const into = join(out, key);
    mkdirSync(into, { recursive: true });

    const archive = join(telo, teloArchiveName(version, target));
    if (!existsSync(archive)) throw new Error(`the telo ${version} release has no ${teloArchiveName(version, target)}.`);
    const teloDir = join(work, `telo-${key}`);
    mkdirSync(teloDir);
    // A tar holds `telo-<version>-<target>/telo`, a zip `telo.exe`.
    const inner = target.os === "windows" ? "telo.exe" : `telo-${version}-${key}/telo`;
    extract(archive, inner, teloDir);
    copyFileSync(join(teloDir, inner), join(into, `telo${exe}`));

    const { archive: pin, file } = caddy.get(`${target.os}-${target.arch}`);
    const response = await fetch(`${pin.source}/${file.name}`);
    if (!response.ok) throw new Error(`${pin.source}/${file.name} answered ${response.status}.`);
    const bytes = held(pin, file, Buffer.from(await response.arrayBuffer()));
    const caddyDir = join(work, `caddy-${key}`);
    mkdirSync(caddyDir);
    writeFileSync(join(caddyDir, file.name), bytes);
    extract(join(caddyDir, file.name), `caddy${exe}`, caddyDir);
    copyFileSync(join(caddyDir, `caddy${exe}`), join(into, `caddy${exe}`));
  }
  console.log(`studio-server-release: telo ${version} and Caddy ${[...caddy.values()][0].archive.tag} laid down for ${TARGETS.length} targets.`);
}

function files(args) {
  const [version, executables, out] = [argument(args, "version"), argument(args, "executables"), argument(args, "out")];
  mkdirSync(out, { recursive: true });
  const listed = [];
  for (const target of TARGETS) {
    const name = executableName(version, target);
    if (!existsSync(join(executables, name))) throw new Error(`${name} is missing from ${executables}.`);
    copyFileSync(join(executables, name), join(out, name));
    listed.push({ name, bytes: readFileSync(join(out, name)) });
  }
  for (const name of INSTALLERS) {
    const text = readFileSync(join(ROOT, UNIT, "install", name), "utf8");
    writeFileSync(join(out, name), renderInstaller(text, version, name), { mode: 0o755 });
  }
  writeFileSync(join(out, "checksums.txt"), checksumsOf(listed));
  console.log(`studio-server-release: ${listed.length} executables, ${INSTALLERS.join(" and ")} and checksums.txt of ${version}.`);
}

function notes(version) {
  const body = renderBody({
    units: [{ key: UNIT, version }],
    repository: process.env.GITHUB_REPOSITORY,
    tag: tagOf(version),
    readChangelog: (key) => {
      const file = join(ROOT, key, "CHANGELOG.md");
      return existsSync(file) ? readFileSync(file, "utf8") : undefined;
    },
  });
  return `${body}\n\n## Install\n\n\`curl -fsSL https://telo.sh/studio.sh | sh\` (macOS, Linux) or \`irm https://telo.sh/studio.ps1 | iex\` (Windows) installs and starts \`telo-studio-server ${version}\`. The assets are \`telo-studio-server-${version}-linux-{amd64,arm64}-{gnu,musl}\`, \`-darwin-{amd64,arm64}\` and \`-windows-{amd64,arm64}.exe\`, and \`checksums.txt\`; a machine that cannot reach GitHub from the script downloads the asset for its system and \`checksums.txt\`, checks it with \`sha256sum -c --ignore-missing checksums.txt\`, and runs it.`;
}

async function redirect(version) {
  const { CF_TOKEN: token, CF_ZONE: zone, GH_TOKEN: ghToken, GITHUB_REPOSITORY: repository } = process.env;
  if (!token || !zone) throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID secrets are required.");
  if (!ghToken || !repository) throw new Error("GH_TOKEN and GITHUB_REPOSITORY are required.");
  const tags = execFileSync("git", ["tag", "--list", `${UNIT_TAG}*`], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  if (!redirectMoves({ version, tags, prefix: UNIT_TAG })) {
    console.log(`studio-server-release: ${version} moves no telo.sh redirect (a candidate, or a higher final is released).`);
    return;
  }
  const github = (path) =>
    fetch(`https://api.github.com/repos/${repository}${path}`, {
      headers: { authorization: `Bearer ${ghToken}`, accept: "application/vnd.github+json" },
    });
  let release;
  for (let page = 1; !release; page++) {
    const listed = await github(`/releases?per_page=100&page=${page}`);
    if (!listed.ok) throw new Error(`Listing releases failed: ${listed.status} ${await listed.text()}`);
    const releases = await listed.json();
    if (releases.length === 0) throw new Error(`there is no GitHub release ${tagOf(version)}.`);
    release = releases.find((candidate) => candidate.tag_name === tagOf(version));
  }
  if (release.draft) throw new Error(`${tagOf(version)} is still a draft; a redirect names only a published release.`);
  const urls = Object.fromEntries(
    release.assets.filter((asset) => INSTALLERS.includes(asset.name)).map((asset) => [asset.name, asset.browser_download_url]),
  );
  const api = `https://api.cloudflare.com/client/v4/zones/${zone}/rulesets`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const answered = await fetch(`${api}/phases/http_request_dynamic_redirect/entrypoint`, { headers });
  if (!answered.ok) throw new Error(`Reading the redirect rules failed: ${answered.status} ${await answered.text()}`);
  const ruleset = await answered.json();
  for (const { file, id, body } of redirectChanges({ ruleset, repository, urls, files: INSTALLERS })) {
    const patched = await fetch(`${api}/${ruleset.result.id}/rules/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) });
    if (!patched.ok) throw new Error(`Moving telo.sh/${file} failed: ${patched.status} ${await patched.text()}`);
    console.log(`telo.sh/${file} -> ${urls[file]}`);
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "prepare") await prepare(args);
  else if (command === "files") files(args);
  else if (command === "notes") process.stdout.write(`${notes(argument(args, "version"))}\n`);
  else if (command === "redirect") await redirect(argument(args, "version"));
  else throw new Error(`unknown command '${command ?? ""}'; use prepare, files, notes or redirect.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`::error::studio-server-release: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
