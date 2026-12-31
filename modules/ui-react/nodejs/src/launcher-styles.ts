/**
 * The custom properties a theme and its tokens declare on `:root`, as rules of
 * `.root`: what the launcher, drawn in a shadow root on another site's page,
 * takes its colours from. `@media` and `@supports` conditions are kept, so a
 * dark scheme stays one.
 */
export function customProperties(css: string): string {
  return walk(css.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\//g, (_, quoted: string | undefined) => quoted ?? " "));
}

/** The top-level parts of `text` ended by `separator`, strings and parentheses skipped. */
function split(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '"' || char === "'") at = closingQuote(text, at);
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === separator && depth === 0) {
      parts.push(text.slice(from, at));
      from = at + 1;
    }
  }
  parts.push(text.slice(from));
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

function closingQuote(text: string, from: number): number {
  for (let at = from + 1; at < text.length; at++) {
    if (text[at] === "\\") at += 1;
    else if (text[at] === text[from]) return at;
  }
  return text.length;
}

function walk(css: string): string {
  let out = "";
  let from = 0;
  for (let at = 0; at < css.length; at++) {
    const char = css[at];
    if (char === '"' || char === "'") at = closingQuote(css, at);
    else if (char === ";") from = at + 1;
    else if (char === "{") {
      const prelude = css.slice(from, at).trim();
      let depth = 1;
      let end = at + 1;
      for (; end < css.length && depth > 0; end++) {
        if (css[end] === '"' || css[end] === "'") end = closingQuote(css, end);
        else if (css[end] === "{") depth += 1;
        else if (css[end] === "}") depth -= 1;
      }
      out += rule(prelude, css.slice(at + 1, end - 1));
      at = end - 1;
      from = end;
    }
  }
  return out;
}

function rule(prelude: string, body: string): string {
  if (/^@(media|supports)\b/.test(prelude)) {
    const inner = walk(body);
    return inner === "" ? "" : `${prelude} {\n${inner}}\n`;
  }
  if (/^@layer\b/.test(prelude)) return walk(body);
  if (prelude.startsWith("@") || !split(prelude, ",").includes(":root")) return "";
  const declarations = split(body, ";").filter((declaration) => /^(--|color-scheme\s*:)/.test(declaration));
  return declarations.length === 0 ? "" : `.root { ${declarations.join("; ")}; }\n`;
}
