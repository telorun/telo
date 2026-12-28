#!/usr/bin/env node
// Links in tracked markdown (and a module's telo.yaml) point at the repository by
// RELATIVE path only. GitHub resolves a relative link against the ref being viewed,
// and the site build and the npm / .vsix packing rewrite it to the tag they
// publish; an absolute URL into the tree is pinned to one ref and goes stale.
// A module's files are published as the module's own bytes, so they may not
// reference the repository tree at all.
//
// A documentation page is also read on GitHub as it is written, so in one a link
// may not start with `/` (it leads nowhere there), and a `#fragment` naming a
// Markdown file in the tree must be a heading of it, named as GitHub names it.
// A link to another repository, as `https://github.com/telorun/platform/blob/main/…`,
// is left alone.
//
// Scope: every tracked `*.md` / `*.mdx` except changelogs, plus `modules/**/telo.yaml`
// (absolute-URL and preview rules only). The `/` and heading rules read the
// documentation pages of `doc-page-scope.mjs`: not `modules/`, `plans/`, `.claude/`,
// `node_modules`, fixtures or changelogs. Links inside fenced code and code spans
// are examples, not links.
//
// Usage: node scripts/check-links.mjs     (exit 1 when any link is refused)

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";

import { isDocPage } from "./doc-page-scope.mjs";
import { anchorsOf, unfencedLines } from "./markdown-anchors.mjs";

const HUB = "https://hub.telo.run/module/oci/ghcr.io/telorun";
const REPO_URL = /\bhttps?:\/\/(?:github\.com\/telorun\/telo\/(?:blob|tree)\/|raw\.githubusercontent\.com\/telorun\/telo\/)[^\s)>\]"'`]*/g;
const PREVIEW_URL = /\bhttps?:\/\/telo\.run\/next(?:\/[^\s)>\]"'`]*)?/g;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Module roots: directories under modules/ holding a tracked telo.yaml, tests and fixtures excluded. */
function moduleRoots(files) {
  return files
    .filter((f) => f.startsWith("modules/") && basename(f) === "telo.yaml")
    .map((f) => posix.dirname(f))
    .filter((dir) => !dir.split("/").some((part) => part === "tests" || part === "__fixtures__"));
}

function innermost(roots, file) {
  let best = null;
  for (const root of roots) {
    if (file.startsWith(`${root}/`) && (best === null || root.length > best.length)) best = root;
  }
  return best;
}

/** [{ line, text }] of the link-bearing prose of a markdown text, code removed. */
function proseLines(text) {
  return unfencedLines(text).map(({ line, text }) => ({
    line,
    text: text.replace(/`[^`]*`/g, (m) => " ".repeat(m.length)),
  }));
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** The anchor a wrong fragment most likely meant, or null when none is close. */
function closestAnchor(fragment, anchors) {
  let best = null;
  let bestDistance = Math.ceil(fragment.length / 2);
  for (const anchor of anchors) {
    const d = anchor.startsWith(fragment) || fragment.startsWith(anchor) ? 1 : distance(fragment, anchor);
    if (anchor && d <= bestDistance && (best === null || d < bestDistance)) [best, bestDistance] = [anchor, d];
  }
  return best;
}

function decoded(text) {
  try {
    return decodeURI(text);
  } catch {
    return text; // an undecodable target is compared as written
  }
}

/** Destinations written as a link: inline, reference definition, html attribute. */
function destinations(text) {
  const found = [];
  for (const m of text.matchAll(/\]\(\s*(<[^>]*>|[^\s)]*)/g)) found.push(m[1].replace(/^<|>$/g, ""));
  const ref = text.match(/^\s{0,3}\[[^\]]+\]:\s*(\S+)/);
  if (ref) found.push(ref[1]);
  for (const m of text.matchAll(/\b(?:href|src)=("|')([^"']*)\1/g)) found.push(m[2]);
  return found;
}

export function refusalsFor({ root, files }) {
  const tracked = new Set(files);
  const dirs = new Set();
  for (const file of files) {
    for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) dirs.add(dir);
  }
  const roots = moduleRoots(files);
  const nameOf = (dir) => dir.replace(/^modules\//, "").replaceAll("/", "-");
  const refused = [];
  const anchorCache = new Map();
  const anchors = (file) => {
    if (!anchorCache.has(file)) anchorCache.set(file, anchorsOf(readFileSync(resolve(root, file), "utf8")));
    return anchorCache.get(file);
  };

  for (const file of files) {
    const isMarkdown = /\.mdx?$/.test(file) && basename(file) !== "CHANGELOG.md";
    const isModuleManifest = file.startsWith("modules/") && basename(file) === "telo.yaml";
    if (!isMarkdown && !isModuleManifest) continue;
    if (!existsSync(resolve(root, file))) continue; // tracked, deleted in the working tree
    const own = file.startsWith("modules/") ? innermost(roots, file) : null;
    const source = readFileSync(resolve(root, file), "utf8");
    const lines = isMarkdown ? proseLines(source) : source.split("\n").map((text, i) => ({ line: i + 1, text }));

    for (const { line, text } of lines) {
      const refuse = (target, reason) => refused.push({ file, line, target, reason });
      for (const [match] of text.matchAll(REPO_URL)) {
        refuse(match, "links into the repository by URL — write a relative path");
      }
      for (const [match] of own !== null ? text.matchAll(PREVIEW_URL) : []) {
        const rest = match.replace(/^https?:\/\/telo\.run\/next\/?/, "");
        refuse(match, `names a preview — link to https://telo.run/${rest}`);
      }
      if (!isMarkdown) continue;

      for (const href of destinations(text)) {
        const page = isDocPage(file);
        if (href.startsWith("/")) {
          if (page) {
            refuse(href, "starts with / and leads nowhere on GitHub — write the relative path of the page's file, or a full https:// URL");
          }
          continue;
        }
        if (!href || SCHEME.test(href) || /[{}$<>]/.test(href)) continue;
        const hash = href.indexOf("#");
        const fragment = hash < 0 ? "" : decoded(href.slice(hash + 1));
        const target = decoded((hash < 0 ? href : href.slice(0, hash)).split("?")[0]);

        let rel = file;
        if (target) {
          rel = posix.normalize(posix.join(posix.dirname(file), target)).replace(/\/$/, "");
          const exists = !rel.startsWith("..") && (tracked.has(rel) || dirs.has(rel));
          if (!exists) {
            refuse(href, "names no tracked file");
            continue;
          }
          if (own !== null && rel !== own && !rel.startsWith(`${own}/`)) {
            const other = innermost(roots, `${rel}/`) ?? innermost(roots, rel);
            const hint = other ? `${HUB}/${nameOf(other)}/` : "a docs page (https://telo.run/…) or another module's hub page";
            refuse(href, `leaves the module — link to ${hint}`);
            continue;
          }
          // GitHub shows a directory's README beneath its listing.
          if (dirs.has(rel)) rel = posix.join(rel, "README.md");
        }

        // `#L10` selects lines of the source view rather than a heading.
        if (!page || !fragment || /^L\d+(-L\d+)?$/.test(fragment)) continue;
        if (!/\.mdx?$/.test(rel) || !tracked.has(rel) || !existsSync(resolve(root, rel))) continue;
        const known = anchors(rel);
        if (known.has(fragment)) continue;
        const near = closestAnchor(fragment, known);
        const path = href.slice(0, hash);
        refuse(
          href,
          `names no heading of ${rel} — ` +
            (near ? `write ${path}#${near}` : "link to a heading it has, or drop the fragment"),
        );
      }
    }
  }
  return refused;
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\0")
    .filter(Boolean);
  const refused = refusalsFor({ root, files });
  for (const { file, line, target, reason } of refused) console.log(`${file}:${line}  ${target}  ${reason}`);
  if (refused.length > 0) {
    console.log(`${refused.length} link${refused.length === 1 ? "" : "s"} refused`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
