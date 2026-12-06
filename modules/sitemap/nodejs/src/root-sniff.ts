import { ERR_SITEMAP_MALFORMED, sitemapError } from "./sitemap-error.js";

export type SitemapType = "urlset" | "sitemapindex" | "text";

/** The head held while the root is undecided; a document with more before its root is refused. */
export const MAX_HEAD_BYTES = 1024 * 1024;

function decodeHead(head: Uint8Array): string {
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le").decode(head);
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder("utf-16be").decode(head);
  return new TextDecoder("utf-8", { ignoreBOM: false }).decode(head).replace(/^﻿/, "");
}

/**
 * What the content is, read from its leading bytes: text not starting with `<`
 * is a plain-text sitemap; markup is a sitemap when its root element is
 * `urlset` or `sitemapindex`. `undefined` means more bytes are needed.
 */
export function sniffRoot(head: Uint8Array, complete: boolean): SitemapType | undefined {
  const text = decodeHead(head);
  let at = 0;
  const skipSpace = () => {
    while (at < text.length && /\s/.test(text[at]!)) at++;
  };
  skipSpace();
  if (at >= text.length) return complete ? "text" : undefined;
  if (text[at] !== "<") return "text";
  for (;;) {
    skipSpace();
    if (at >= text.length) return complete ? malformed("the document has no root element") : undefined;
    if (text[at] !== "<") return malformed("the document has no root element");
    let next = -1;
    const found = (index: number, length: number) => (index < 0 ? -1 : index + length);
    if (text.startsWith("<?", at)) next = found(text.indexOf("?>", at), 2);
    else if (text.startsWith("<!--", at)) next = found(text.indexOf("-->", at), 3);
    else if (text.startsWith("<!", at)) {
      const open = text.indexOf("[", at);
      const close = text.indexOf(">", at);
      next = open >= 0 && (close < 0 || open < close) ? found(text.indexOf("]>", open), 2) : found(close, 1);
    } else {
      const root = /^<(?:[^\s:>/]+:)?([^\s>/]+)[\s>/]/.exec(text.slice(at, at + 512));
      if (!root) return complete ? malformed("the root element cannot be read") : undefined;
      if (root[1] === "urlset" || root[1] === "sitemapindex") return root[1];
      return malformed(`the root element is '${root[1]}', not 'urlset' or 'sitemapindex'`);
    }
    if (next < 0) return complete ? malformed("the document ends inside its prolog") : undefined;
    at = next;
  }
}

function malformed(why: string): never {
  throw sitemapError(ERR_SITEMAP_MALFORMED, `Not a sitemap: ${why}.`);
}
