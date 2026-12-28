// Which tracked Markdown files are documentation pages the site can render, for
// the checks that hold those pages: every one outside `modules/` (published as a
// module's own bytes and rendered by the hub), `plans/`, `.claude/`,
// `node_modules`, test fixtures and changelogs.

const OUTSIDE = new Set(["node_modules", "__fixtures__"]);

export function isDocPage(file) {
  if (!/\.mdx?$/.test(file)) return false;
  if (/^(modules|plans|\.claude)\//.test(file)) return false;
  const parts = file.split("/");
  return parts.at(-1) !== "CHANGELOG.md" && !parts.some((part) => OUTSIDE.has(part));
}
