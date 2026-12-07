#!/usr/bin/env node
// The GitHub release of the control plane, `apps/control-plane@<version>`, and the telo.sh
// redirects to its files.
//
//   notes      the release's body: the changelog entries of `apps/control-plane` and
//              `apps/agent` (one release group) at the version, as `github-releases.mjs`
//              renders a release.
//   redirect   moves `telo.sh/control-plane.sh` and `/compose.yaml` to the release's assets
//              (`docker.sh` has none: a control plane serves its own): Cloudflare dynamic redirect rules, each found by its current
//              target (a GitHub release download of that file in this repository), so no rule id
//              is stored. Only a final moves them, and only forward: never past a final
//              `apps/control-plane@*` tag of a higher version. Both rules are resolved before any
//              is changed, and exactly one rule per file must match.
//
// Usage: node scripts/control-plane-release.mjs notes --version <v>
//        CF_TOKEN=… CF_ZONE=… GH_TOKEN=… GITHUB_REPOSITORY=owner/repo
//          node scripts/control-plane-release.mjs redirect --version <v>

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { renderBody } from "./github-releases.mjs";
import { ROOT, compareVersions } from "./version-line.mjs";

export const UNITS = ["apps/control-plane", "apps/agent"];
export const REDIRECTED = ["control-plane.sh", "compose.yaml"];
const UNIT_TAG = "apps/control-plane@";

export const tagOf = (version) => `${UNIT_TAG}${version}`;

/** Whether the redirects may move to `version`: a final no final tag of `prefix` (a unit's, `apps/control-plane@`) exceeds. */
export function redirectMoves({ version, tags, prefix = UNIT_TAG }) {
  if (version.includes("-")) return false;
  return !tags
    .filter((tag) => tag.startsWith(prefix))
    .map((tag) => tag.slice(prefix.length))
    .some((other) => /^\d+\.\d+\.\d+$/.test(other) && compareVersions(other, version) > 0);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The rule changes moving each redirected file (`files`, this release's) to `urls[file]`: `[{ file, id, body }]`.
 * `ruleset` is the zone's dynamic redirect entrypoint as Cloudflare answers it.
 */
export function redirectChanges({ ruleset, repository, urls, files = REDIRECTED }) {
  const rules = ruleset.result?.rules ?? [];
  return files.map((file) => {
    const pattern = new RegExp(`^https://github\\.com/${escape(repository)}/releases/download/[^?#]+/${escape(file)}$`);
    const matches = rules.filter(
      (rule) => rule.action === "redirect" && pattern.test(rule.action_parameters?.from_value?.target_url?.value ?? ""),
    );
    if (matches.length !== 1) {
      throw new Error(`expected one redirect rule targeting ${file} of a release of ${repository}, found ${matches.length}.`);
    }
    const [rule] = matches;
    if (!urls[file]) throw new Error(`the release has no ${file}.`);
    const { action, expression, action_parameters, description, enabled, ref } = rule;
    const body = Object.fromEntries(
      Object.entries({ action, expression, action_parameters, description, enabled, ref }).filter(([, value]) => value !== undefined),
    );
    body.action_parameters = {
      ...body.action_parameters,
      from_value: { ...body.action_parameters.from_value, target_url: { ...body.action_parameters.from_value.target_url, value: urls[file] } },
    };
    return { file, id: rule.id, body };
  });
}

/** The download address of each redirected file of release `tag`, as GitHub states it. */
async function downloadUrls({ github, tag }) {
  let release;
  for (let page = 1; !release; page++) {
    const listed = await github(`/releases?per_page=100&page=${page}`);
    if (!listed.ok) throw new Error(`Listing releases failed: ${listed.status} ${await listed.text()}`);
    const releases = await listed.json();
    if (releases.length === 0) throw new Error(`there is no GitHub release ${tag}.`);
    release = releases.find((candidate) => candidate.tag_name === tag);
  }
  if (release.draft) throw new Error(`${tag} is still a draft; a redirect names only a published release.`);
  return Object.fromEntries(
    release.assets.filter((asset) => REDIRECTED.includes(asset.name)).map((asset) => [asset.name, asset.browser_download_url]),
  );
}

async function redirect(version) {
  const { CF_TOKEN: token, CF_ZONE: zone, GH_TOKEN: ghToken, GITHUB_REPOSITORY: repository } = process.env;
  if (!token || !zone) throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID secrets are required.");
  if (!ghToken || !repository) throw new Error("GH_TOKEN and GITHUB_REPOSITORY are required.");
  const tags = execFileSync("git", ["tag", "--list", `${UNIT_TAG}*`], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  if (!redirectMoves({ version, tags })) {
    console.log(`control-plane-release: ${version} moves no telo.sh redirect (a candidate, or a higher final is released).`);
    return;
  }
  const github = (path, init = {}) =>
    fetch(`https://api.github.com/repos/${repository}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${ghToken}`, accept: "application/vnd.github+json", ...init.headers },
    });
  const urls = await downloadUrls({ github, tag: tagOf(version) });
  const api = `https://api.cloudflare.com/client/v4/zones/${zone}/rulesets`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const answered = await fetch(`${api}/phases/http_request_dynamic_redirect/entrypoint`, { headers });
  if (!answered.ok) throw new Error(`Reading the redirect rules failed: ${answered.status} ${await answered.text()}`);
  const ruleset = await answered.json();
  for (const { file, id, body } of redirectChanges({ ruleset, repository, urls })) {
    const patched = await fetch(`${api}/${ruleset.result.id}/rules/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) });
    if (!patched.ok) throw new Error(`Moving telo.sh/${file} failed: ${patched.status} ${await patched.text()}`);
    console.log(`telo.sh/${file} -> ${urls[file]}`);
  }
}

/** What the release's notes say of the agent's programs, which ride beside the install files as assets. */
const programs = (version) =>
  [
    "## Agent programs",
    "",
    `The native agent's programs are assets of this release, with no tag of their own: \`telo-agent-${version}-linux-amd64\` and \`telo-agent-${version}-linux-arm64\`, the pinned Caddy and lego archives for both architectures, and \`checksums.txt\` listing them. A control plane serves them at \`/agent/download/{file}\`.`,
  ].join("\n");

function notes(version) {
  return `${renderBody({
    units: UNITS.map((key) => ({ key, version })),
    repository: process.env.GITHUB_REPOSITORY,
    tag: tagOf(version),
    readChangelog: (key) => {
      const file = join(ROOT, key, "CHANGELOG.md");
      return existsSync(file) ? readFileSync(file, "utf8") : undefined;
    },
  })}\n\n${programs(version)}`;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const at = args.indexOf("--version");
  const version = at === -1 ? undefined : args[at + 1];
  if (!version) throw new Error("--version is required.");
  if (command === "notes") process.stdout.write(`${notes(version)}\n`);
  else if (command === "redirect") await redirect(version);
  else throw new Error(`unknown command '${command ?? ""}'; use notes or redirect.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`::error::control-plane-release: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
