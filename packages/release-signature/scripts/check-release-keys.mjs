#!/usr/bin/env node
// Refuses a release-keys.dsse.json whose payload changed without a higher version: whoever accepted
// the earlier set at that version would never learn the change.
//
//   node scripts/check-release-keys.mjs --base <git ref>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = "release-keys.dsse.json";
const at = process.argv.indexOf("--base");
const base = at === -1 ? undefined : process.argv[at + 1];
if (!base) {
  console.error("check-release-keys: --base <git ref> names what the committed file is compared with.");
  process.exit(2);
}

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const payloadOf = (text) => Buffer.from(JSON.parse(text).payload, "base64url").toString("utf8");

// A ref that does not resolve fails here, so a missing file below means only that.
git("rev-parse", "--verify", "--quiet", `${base}^{commit}`);
if (git("ls-tree", "--name-only", base, "--", FILE).trim() === "") process.exit(0);

const before = payloadOf(git("show", `${base}:./${FILE}`));
const now = payloadOf(readFileSync(join(root, FILE), "utf8"));
if (before === now) process.exit(0);
const [was, is] = [JSON.parse(before).version, JSON.parse(now).version];
if (!(is > was)) {
  console.error(`check-release-keys: the payload of ${FILE} changed and its version went from ${was} to ${is}. A changed keys set takes a higher version.`);
  process.exit(1);
}
