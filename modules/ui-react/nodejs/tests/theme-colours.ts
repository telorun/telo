/**
 * A theme stylesheet's colours as the browser would compute them: the custom
 * properties of its `:root` rules in either scheme, `var()`, `oklch()` written
 * out or relative to a colour, `color-mix()` and alpha, and the WCAG contrast between what is drawn and what
 * it stands on. Both built-in looks are judged by it.
 */

export type Scheme = "light" | "dark";

/** A colour: gamma-encoded sRGB channels and an alpha. */
interface Colour {
  rgb: [number, number, number];
  alpha: number;
}

/** Where a colour is written: an expression, or one property of the rule naming a selector. */
export type Source = string | { rule: string; property: string };

/** One thing drawn on grounds stacked bottom first, and the least contrast it needs with them. */
export interface Pair {
  drawn: Source;
  on: Source[];
  atLeast: number;
}

interface Rule {
  scheme: Scheme;
  selectors: string[];
  declarations: Map<string, string>;
}

/** `text` split at `separator` wherever no bracket is open. */
function split(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    if (text[at] === "(" || text[at] === "[") depth++;
    else if (text[at] === ")" || text[at] === "]") depth--;
    else if (depth === 0 && text[at] === separator) {
      parts.push(text.slice(from, at));
      from = at + 1;
    }
  }
  return [...parts, text.slice(from)].map((part) => part.trim()).filter(Boolean);
}

/** Every style rule of a stylesheet outside a width query, with the scheme it applies under. */
function parse(css: string, scheme: Scheme = "light"): Rule[] {
  const rules: Rule[] = [];
  let at = 0;
  while (at < css.length) {
    const open = css.indexOf("{", at);
    if (open < 0) break;
    let depth = 1;
    let close = open + 1;
    for (; depth > 0 && close < css.length; close++) depth += css[close] === "{" ? 1 : css[close] === "}" ? -1 : 0;
    const prelude = css.slice(at, open).trim();
    const body = css.slice(open + 1, close - 1);
    if (prelude.startsWith("@media") && prelude.includes("prefers-color-scheme: dark")) rules.push(...parse(body, "dark"));
    else if (!prelude.startsWith("@")) {
      const declarations = new Map<string, string>();
      for (const declaration of split(body, ";")) {
        const colon = declaration.indexOf(":");
        declarations.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim());
      }
      rules.push({ scheme, selectors: split(prelude, ","), declarations });
    }
    at = close;
  }
  return rules;
}

const linear = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const encoded = (value: number) => {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
};

function fromOklab([l, a, b]: number[]): Colour["rgb"] {
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    encoded(4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short),
    encoded(-1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short),
    encoded(-0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short),
  ];
}

function toOklab(rgb: Colour["rgb"]): number[] {
  const [r, g, b] = rgb.map(linear);
  const long = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const medium = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const short = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short,
    1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short,
    0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short,
  ];
}

const number = (text: string) => (text.endsWith("%") ? Number.parseFloat(text) / 100 : Number(text));

/** A colour's lightness, chroma and hue, as `oklch(from …)` names them. */
function toOklch(rgb: Colour["rgb"]): Record<"l" | "c" | "h", number> {
  const [l, a, b] = toOklab(rgb);
  return { l, c: Math.hypot(a, b), h: (Math.atan2(b, a) * 180) / Math.PI };
}

/** One channel of a relative colour: a number, one of the origin's channels, or `calc(<channel> <operator> <number>)`. */
function channel(text: string, origin: Record<string, number>): number {
  const calc = /^calc\((\w+) ([-+*/]) ([0-9.]+)\)$/.exec(text);
  if (!calc) return Object.hasOwn(origin, text) ? origin[text] : number(text);
  const [, name, operator, by] = calc;
  const [left, right] = [origin[name], Number(by)];
  return operator === "+" ? left + right : operator === "-" ? left - right : operator === "*" ? left * right : left / right;
}

function mix(space: string, first: [Colour, number], second: [Colour, number]): Colour {
  const [one, share] = first;
  const [other, rest] = second;
  const channels = (colour: Colour) => (space === "in oklab" ? toOklab(colour.rgb) : [...colour.rgb]);
  const alpha = one.alpha * share + other.alpha * rest;
  if (alpha === 0) return { rgb: [0, 0, 0], alpha: 0 };
  const mixed = channels(one).map((value, at) => (value * one.alpha * share + channels(other)[at] * other.alpha * rest) / alpha);
  return { rgb: space === "in oklab" ? fromOklab(mixed) : (mixed as Colour["rgb"]), alpha };
}

const over = (top: Colour, ground: Colour): Colour => ({
  rgb: top.rgb.map((value, at) => value * top.alpha + ground.rgb[at] * (1 - top.alpha)) as Colour["rgb"],
  alpha: 1,
});

function luminance({ rgb }: Colour): number {
  const [r, g, b] = rgb.map(linear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export interface Look {
  /** What `pair` comes to in `scheme`. */
  contrast(pair: Pair, scheme: Scheme): number;
}

/**
 * A look read from its stylesheet. `tokens` are those a theme gives outside it,
 * which the stylesheet's own declarations override; `brand` are an
 * application's, which override both.
 */
export function look(css: string, { tokens = {}, brand = {} }: { tokens?: Record<string, string>; brand?: Record<string, string> } = {}): Look {
  const rules = parse(css.replace(/\/\*[\s\S]*?\*\//g, ""));
  const property = (token: string) => `--telo-${token.replaceAll(".", "-")}`;
  const applying = (scheme: Scheme) => rules.filter((rule) => rule.scheme === "light" || rule.scheme === scheme);

  function properties(scheme: Scheme): Map<string, string> {
    const found = new Map(Object.entries(tokens).map(([token, value]) => [property(token), value]));
    for (const rule of applying(scheme)) {
      if (!rule.selectors.includes(":root")) continue;
      for (const [name, value] of rule.declarations) if (name.startsWith("--")) found.set(name, value);
    }
    for (const [token, value] of Object.entries(brand)) found.set(property(token), value);
    return found;
  }

  function colour(expression: string, scope: Map<string, string>): Colour {
    const text = expression.trim();
    if (text === "transparent") return { rgb: [0, 0, 0], alpha: 0 };
    const hex = /^#([0-9a-f]{6})$/i.exec(text);
    if (hex) return { rgb: [0, 2, 4].map((at) => Number.parseInt(hex[1].slice(at, at + 2), 16) / 255) as Colour["rgb"], alpha: 1 };
    const call = /^([a-z-]+)\((.*)\)$/s.exec(text);
    if (!call) throw new Error(`Not a colour: ${text}`);
    const [, name, inside] = call;
    if (name === "var") {
      const [wanted, fallback] = split(inside, ",");
      const value = scope.get(wanted) ?? fallback;
      if (value === undefined) throw new Error(`Nothing gives ${wanted} a value`);
      return colour(value, scope);
    }
    if (name === "oklch") {
      const [channels, alpha] = split(inside, "/");
      const written = split(channels, " ");
      const origin = written[0] === "from" ? toOklch(colour(written[1], scope).rgb) : undefined;
      const [l, c, h] = origin ? written.slice(2).map((each) => channel(each, origin)) : written.map(number);
      const angle = (h * Math.PI) / 180;
      return { rgb: fromOklab([l, c * Math.cos(angle), c * Math.sin(angle)]), alpha: alpha === undefined ? 1 : number(alpha) };
    }
    if (name === "color-mix") {
      const [space, ...sides] = split(inside, ",");
      const [first, second] = sides.map((side) => {
        const share = /\s([0-9.]+%)$/.exec(side);
        return { colour: colour(share ? side.slice(0, share.index) : side, scope), share: share ? number(share[1]) : undefined };
      });
      const share = first.share ?? 1 - (second.share ?? 0.5);
      return mix(space, [first.colour, share], [second.colour, second.share ?? 1 - share]);
    }
    throw new Error(`Not a colour this reads: ${text}`);
  }

  function written(source: Source, scheme: Scheme): string {
    if (typeof source === "string") return source;
    const value = applying(scheme)
      .filter((rule) => rule.selectors.includes(source.rule))
      .map((rule) => rule.declarations.get(source.property))
      .filter((found) => found !== undefined)
      .at(-1);
    if (value === undefined) throw new Error(`No rule '${source.rule}' declares ${source.property}`);
    return value;
  }

  return {
    contrast({ drawn, on }, scheme) {
      const scope = properties(scheme);
      const read = (source: Source) => colour(written(source, scheme), scope);
      const ground = on.map(read).reduce((below, above) => over(above, below), { rgb: [1, 1, 1], alpha: 1 } as Colour);
      const [light, dark] = [luminance(over(read(drawn), ground)), luminance(ground)].sort((a, b) => b - a);
      return (light + 0.05) / (dark + 0.05);
    },
  };
}

/** Every pair below its least contrast, in either scheme. */
export function shortOfContrast(judged: Look, pairs: Pair[]): string[] {
  const name = (source: Source) => (typeof source === "string" ? source : `${source.rule} ${source.property}`);
  return (["light", "dark"] as const).flatMap((scheme) =>
    pairs.flatMap((pair) => {
      const found = judged.contrast(pair, scheme);
      return found >= pair.atLeast ? [] : [`${scheme}: ${name(pair.drawn)} on ${pair.on.map(name).join(" + ")} is ${found.toFixed(2)}, needs ${pair.atLeast}`];
    }),
  );
}
