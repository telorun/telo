#!/usr/bin/env bun
// Writes the documentation pages derived from the tree: the examples index, the
// CEL reference and the standard library index. They are committed; `--check`
// writes nothing and fails when one no longer matches what it is derived from.
//
// Run with bun, which reads the analyzer and templating from this checkout's
// sources, so no build is needed and an uncommitted change is seen.
//
// Usage: pnpm run generate:docs [--check]

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Every derived page, rendered from the tree at `root`. */
async function renderDerivedPages(root) {
  const [{ renderExamplesIndex }, { renderCelReference }, { renderStandardLibrary }] = await Promise.all([
    import("./derived-pages/examples-index.mjs"),
    import("./derived-pages/cel-reference.mjs"),
    import("./derived-pages/standard-library.mjs"),
  ]);
  return [
    { file: "examples/INDEX.md", text: renderExamplesIndex(join(root, "examples")) },
    { file: "docs/cel-reference.md", text: renderCelReference() },
    { file: "docs/reference/standard-library.md", text: renderStandardLibrary(join(root, "modules")) },
  ];
}

/** The files among `pages` whose content under `root` is not the rendered one. */
export function stalePages(root, pages) {
  return pages
    .filter(({ file, text }) => {
      const path = join(root, file);
      return !existsSync(path) || readFileSync(path, "utf8") !== text;
    })
    .map(({ file }) => file);
}

async function main(args) {
  const unknown = args.filter((arg) => arg !== "--check");
  if (unknown.length > 0) {
    console.error(`generate:docs: unknown argument "${unknown[0]}"; the only one is --check`);
    process.exit(1);
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const pages = await renderDerivedPages(root);
  const stale = stalePages(root, pages);
  if (args.includes("--check")) {
    for (const file of stale) console.error(`${file} is stale. Run: pnpm run generate:docs`);
    if (stale.length > 0) process.exit(1);
    console.log("Derived pages: up to date.");
    return;
  }
  for (const { file, text } of pages) {
    if (!stale.includes(file)) continue;
    writeFileSync(join(root, file), text);
    console.log(`wrote ${file}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
