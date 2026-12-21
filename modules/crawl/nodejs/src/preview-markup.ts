import type { HtmlNode, Parsed } from "@telorun/html";

/** The attributes CSS selectors of a site definition commonly read; every other is left out. */
const KEPT_ATTRIBUTES = ["id", "class", "itemtype", "itemprop", "role", "href", "rel"] as const;
/** Elements whose content no selector of a site reads. */
const DROPPED_ELEMENTS = new Set(["script", "style", "noscript", "template"]);

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function serialize(nodes: readonly HtmlNode[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") {
      const text = node.text.replace(/\s+/g, " ");
      if (text.trim() !== "") out += escapeText(text);
      continue;
    }
    if (node.type !== "element" || (node.namespace === undefined && DROPPED_ELEMENTS.has(node.tag))) continue;
    const attributes = KEPT_ATTRIBUTES.filter((name) => node.attrs[name] !== undefined)
      .map((name) => ` ${name}="${escapeAttribute(node.attrs[name]!)}"`)
      .join("");
    const content = serialize(node.children);
    // An element neither a kept attribute nor any content distinguishes tells a selector nothing.
    if (attributes === "" && content === "") continue;
    out += `<${node.tag}${attributes}>${content}</${node.tag}>`;
  }
  return out;
}

/**
 * A page reduced to what a site's selectors read: its elements, their text and
 * the attributes `id`, `class`, `itemtype`, `itemprop`, `role`, `href` and
 * `rel`, without scripts, styles, comments or elements that carry none of it,
 * cut at `maxLength` code points.
 */
export function reducedMarkup(document: Parsed, maxLength: number): string {
  const markup = serialize(document.nodes);
  if (markup.length <= maxLength) return markup;
  return Array.from(markup).slice(0, maxLength).join("");
}
