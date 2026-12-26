#!/usr/bin/env node
// Rewrites every `.js` file under a directory as Telo ships it: no comment, ASCII
// alone (`shippedJavaScript`). A package's `build` and `prepack` run it right after
// each `tsc`, so what a checkout, an image and a tarball load is one text. The
// `.d.ts` files keep their comments, and a license notice a file held goes to
// `<file>.LEGAL.txt` beside it.
//
// Usage: node scripts/strip-shipped-javascript.mjs <dir>

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUNDLE_NOTICES_SUFFIX, joinNotices } from "../kernel/nodejs/src/controller-loaders/bundle-notices.ts";
import { legalCommentsOf, shippedJavaScript } from "../kernel/nodejs/src/controller-loaders/shipped-javascript.ts";

const [dir, ...rest] = process.argv.slice(2);
if (!dir || rest.length > 0) {
  console.error("usage: strip-shipped-javascript.mjs <dir>");
  process.exit(2);
}

const files = readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
  .map((entry) => join(entry.parentPath, entry.name));
if (files.length === 0) {
  console.error(`${dir} holds no .js file: build it first.`);
  process.exit(1);
}
for (const file of files) {
  const text = readFileSync(file, "utf8");
  let shipped, notices;
  try {
    shipped = shippedJavaScript(text);
    notices = joinNotices(legalCommentsOf(text));
  } catch (err) {
    throw new Error(`${file}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  // A file already shipped holds no notice: what stands beside it is its own.
  if (notices !== "") writeFileSync(`${file}${BUNDLE_NOTICES_SUFFIX}`, notices);
  if (shipped !== text) writeFileSync(file, shipped);
}
