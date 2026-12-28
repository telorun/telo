// The anchors a Markdown file offers on GitHub, and the lines of it that are
// prose rather than code.

/** [{ line, text }] of the lines outside fenced code; `line` is 1-based. */
export function unfencedLines(text) {
  const out = [];
  let fence = null;
  text.split("\n").forEach((line, index) => {
    // Any indentation and a quote or list marker: a fence may stand in a list item or a quote.
    const marker = line.match(/^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/);
    if (fence === null) {
      // A backtick run followed by another backtick is an inline code span, not a fence.
      if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) fence = marker[1];
      else out.push({ line: index + 1, text: line });
    } else if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
      fence = null;
    }
  });
  return out;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** What a heading's source renders as: the text GitHub derives its anchor from. */
function renderedText(source) {
  // Code spans are held as placeholders, so links and emphasis around them still resolve.
  const codes = [];
  const held = source.replace(/`([^`]*)`/g, (_, code) => `\u0000${codes.push(code) - 1}\u0000`);
  let untagged = held
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[((?:[^\][]|\[[^\]]*\])*)\](?:\([^)]*\)|\[[^\]]*\])/g, "$1");
  // Until nothing is left to remove: taking one tag out can join the pieces of another.
  for (let before = ""; before !== untagged; ) {
    before = untagged;
    untagged = untagged.replace(/<\/?[a-zA-Z][^>]*>/g, "");
  }
  const plain = untagged
    .replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (all, name) => {
      if (name[0] !== "#") return ENTITIES[name] ?? all;
      return String.fromCodePoint(Number(name[1] === "x" ? `0${name.slice(1)}` : name.slice(1)));
    })
    .replace(/(^|[^\p{L}\p{N}])(_{1,3})(?=\S)(.*?\S)\2(?![\p{L}\p{N}])/gu, "$1$3");
  return plain.replace(/\u0000(\d+)\u0000/g, (_, index) => codes[Number(index)]);
}

function slug(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replaceAll(" ", "-");
}

/** Every anchor of a Markdown file: its headings, and any `id` / `name` written in HTML. */
export function anchorsOf(source) {
  const body = source.replace(/^---\n[\s\S]*?\n---(?=\n|$)/, (front) => front.replace(/[^\n]/g, ""));
  const anchors = new Set();
  const taken = new Map();
  const add = (heading) => {
    const base = slug(renderedText(heading));
    let anchor = base;
    while (taken.has(anchor)) {
      taken.set(base, taken.get(base) + 1);
      anchor = `${base}-${taken.get(base)}`;
    }
    taken.set(anchor, 0);
    anchors.add(anchor);
  };

  let paragraph = [];
  let previous = 0;
  let comment = false;
  for (const { line, text: source } of unfencedLines(body)) {
    if (line !== previous + 1) paragraph = [];
    previous = line;
    // HTML comments, possibly spanning lines, hold no heading or anchor.
    let text = "";
    for (let rest = source; rest !== null; ) {
      if (comment) {
        const end = rest.indexOf("-->");
        if (end < 0) break;
        rest = rest.slice(end + 3);
        comment = false;
      }
      const start = rest.indexOf("<!--");
      if (start < 0) {
        text += rest;
        rest = null;
      } else {
        text += rest.slice(0, start);
        rest = rest.slice(start + 4);
        comment = true;
      }
    }
    for (const [, id] of text.replace(/`[^`]*`/g, "").matchAll(/<[a-zA-Z][^>]*?\s(?:id|name)=["']([^"']+)["']/g)) {
      anchors.add(id);
    }
    const atx = text.match(/^\s{0,3}(?:(?:>|[-*+]|\d+[.)])\s+)*#{1,6}(?:\s+(.*?))?(?:\s+#+)?\s*$/);
    if (atx) {
      add(atx[1] ?? "");
      paragraph = [];
    } else if (paragraph.length > 0 && /^\s{0,3}(=+|-+)\s*$/.test(text)) {
      add(paragraph.join(" "));
      paragraph = [];
    } else if (!text.trim() || /^\s*([>|<]|[-*+]\s|\d+[.)]\s|-{3,}|\*{3,})/.test(text) || /^ {4}/.test(text)) {
      paragraph = [];
    } else {
      paragraph.push(text.trim());
    }
  }
  return anchors;
}
