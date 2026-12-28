// Remark plugin: a relative link in a doc that the site does not render becomes a
// link into the repository at the tag being built (TELO_SITE_TAG), so a link to a
// spec or a source file reads the same tree the site was built from. A link to a
// page the site renders is left for Docusaurus to turn into a site link; a link to
// nothing in the repository is left as written (`pnpm run check:links` owns it).
//
// Registered BEFORE Docusaurus' own link handling: that step would otherwise
// bundle a linked non-markdown file into the build as an asset.
//
// The committed examples index runs each example from `main`; a build of a
// release tag runs the tag's (`atSiteTag`, which the llms.txt companions share).

const path = require("node:path");
const { repoUrl } = require("../../scripts/repo-links.cjs");

const repoRoot = path.resolve(__dirname, "..", "..");

const EXAMPLES_INDEX = path.join(repoRoot, "examples", "INDEX.md");

/** A page's text or one of its URLs, the examples' raw address (plain or URL-encoded) at `tag`. */
function atSiteTag(text, file, tag) {
  if (tag === "main" || path.resolve(file) !== EXAMPLES_INDEX) return text;
  return text
    .replaceAll("/refs/heads/main/examples/", `/refs/tags/${tag}/examples/`)
    .replaceAll("%2Frefs%2Fheads%2Fmain%2Fexamples%2F", `%2Frefs%2Ftags%2F${encodeURIComponent(tag)}%2Fexamples%2F`);
}

module.exports = function remarkRepoLinks({ rendered, tag }) {
  const renderedPaths = new Set(rendered);
  return (tree, file) => {
    if (!file || !file.path) return;
    const fromDir = path.relative(repoRoot, path.dirname(file.path)).split(path.sep).join("/");
    const rewrite = (node) => {
      const url = node.url;
      if (typeof url !== "string") return;
      const written = url.split(/[?#]/)[0];
      if (written && renderedPaths.has(path.posix.normalize(path.posix.join(fromDir, written)))) return;
      node.url = repoUrl(url, { repoRoot, fromDir, tag }) ?? url;
    };
    const walk = (node) => {
      if (typeof node.url === "string") node.url = atSiteTag(node.url, file.path, tag);
      if (node.type === "code") node.value = atSiteTag(node.value, file.path, tag);
      // Images stay Docusaurus', which bundles them with the build.
      if (node.type === "link" || node.type === "definition") rewrite(node);
      if (Array.isArray(node.children)) for (const child of node.children) walk(child);
    };
    walk(tree);
  };
};
module.exports.atSiteTag = atSiteTag;
