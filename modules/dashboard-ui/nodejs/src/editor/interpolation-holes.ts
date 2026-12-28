/** Where a quoted literal of an expression ends, opened at `from`: past its last quote, or undefined where it never does. */
function literalEnd(text: string, from: number): number | undefined {
  const quote = text[from]!;
  if (quote === "`") {
    const end = /[`\n\r]/g;
    end.lastIndex = from + 1;
    const found = end.exec(text);
    return found?.[0] === "`" ? found.index + 1 : undefined;
  }
  const raw = /(?<!\w)b?r$/i.test(text.slice(Math.max(0, from - 3), from));
  const triple = text.startsWith(quote.repeat(3), from);
  const close = triple ? quote.repeat(3) : quote;
  const breaks = (at: number): boolean => !triple && (text[at] === "\n" || text[at] === "\r");
  for (let at = from + close.length; at < text.length; ) {
    if (text.startsWith(close, at)) return at + close.length;
    if (breaks(at)) return undefined;
    at += text[at] === "\\" && !(raw && (at + 1 >= text.length || breaks(at + 1))) ? 2 : 1;
  }
  return undefined;
}

/** How many expressions a text holds in its `${{ }}` holes, one that never closes making it a single mistake. */
export function holesIn(text: string): number {
  let holes = 0;
  for (let open = text.indexOf("${{"); open >= 0; holes += 1) {
    let [at, braces] = [open + 3, 0];
    for (; text[at] !== "}" || braces > 0; ) {
      const letter = text[at];
      if (letter === undefined) return 1;
      if (letter === "'" || letter === '"' || letter === "`") {
        const end = literalEnd(text, at);
        if (end === undefined) return 1;
        at = end;
        continue;
      }
      if (letter === "{") braces += 1;
      else if (letter === "}") braces -= 1;
      at += 1;
    }
    if (text[at + 1] !== "}") return 1;
    open = text.indexOf("${{", at + 2);
  }
  return holes;
}
