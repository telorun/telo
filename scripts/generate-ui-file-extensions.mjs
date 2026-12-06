#!/usr/bin/env node
// Writes modules/ui/conformance/file-extensions.json, the closed table from a file
// name's extension to the media type every renderer judges the file by, from the
// IANA-registered types (`source: "iana"`) of the mime-db version the root
// package.json pins exactly. An extension several registered types list goes to
// the one without a vendor, personal or unregistered facet (`vnd.`, `prs.`, `x.`,
// `x-`), then the one outside `application/`, then the first in code-point order.
// The table is checked in, and so is its copy beside the ui-react renderer's source,
// which a bundle can import; edit this script, never either, and run it again.
//
// Usage: node scripts/generate-ui-file-extensions.mjs [--check]
//   --check  write nothing; fail when the committed table differs from the generated one

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const tablePaths = [
  join(repoRoot, "modules", "ui", "conformance", "file-extensions.json"),
  join(repoRoot, "modules", "ui-react", "nodejs", "src", "browser", "file-extensions.json"),
];
const check = process.argv.includes("--check");

const require = createRequire(join(repoRoot, "package.json"));
const pinned = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).devDependencies?.["mime-db"];
const { version } = require("mime-db/package.json");
if (pinned !== version) {
  throw new Error(`package.json pins mime-db ${pinned ?? "nowhere"}, but ${version} is installed; run pnpm install`);
}
const db = require("mime-db");

const faceted = (type) => /^(vnd|prs|x)[.-]/.test(type.slice(type.indexOf("/") + 1));
/** Whether `a` is preferred over `b` for an extension both list. */
const preferred = (a, b) => {
  if (faceted(a) !== faceted(b)) return !faceted(a);
  const appA = a.startsWith("application/");
  if (appA !== b.startsWith("application/")) return !appA;
  return a < b;
};

const extensions = {};
for (const [type, entry] of Object.entries(db)) {
  if (entry.source !== "iana" || !Array.isArray(entry.extensions)) continue;
  for (const extension of entry.extensions) {
    const key = extension.toLowerCase();
    const held = extensions[key];
    if (held === undefined || preferred(type, held)) extensions[key] = type;
  }
}

const table = {
  description:
    "The media type a file's extension stands for, which every renderer judges a picked or dropped file by before the browser's own type: the extension is the text after the name's last dot — a dot opening the name aside — in lower case. Generated from the IANA-registered types of the mime-db version `source` names; an extension several registered types list goes to the one without a vendor, personal or unregistered facet, then the one outside `application/`, then the first in code-point order.",
  source: { package: "mime-db", version, types: "iana" },
  extensions: Object.fromEntries(Object.keys(extensions).sort().map((key) => [key, extensions[key]])),
};
const text = `${JSON.stringify(table, null, 2)}\n`;

if (check) {
  const stale = tablePaths.filter((path) => {
    try {
      return readFileSync(path, "utf8") !== text;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return true;
    }
  });
  if (stale.length > 0) {
    console.error(`${stale.join(", ")} ${stale.length === 1 ? "is" : "are"} not what scripts/generate-ui-file-extensions.mjs generates from mime-db ${version}; run it and commit the result.`);
    process.exit(1);
  }
  console.log(`both file-extensions.json tables match mime-db ${version} (${Object.keys(extensions).length} extensions).`);
} else {
  for (const path of tablePaths) writeFileSync(path, text);
  console.log(`wrote ${tablePaths.join(" and ")}: ${Object.keys(extensions).length} extensions from mime-db ${version}.`);
}
