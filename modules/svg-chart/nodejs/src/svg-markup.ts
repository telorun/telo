/** Writes SVG markup. What it is given is data, a category's name or a colour out of a row, so nothing of it is written unescaped. */

export type Attributes = Readonly<Record<string, string | number | undefined>>;

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** What XML has no way to hold, escaped or not: control characters, and half of a character. */
const UNWRITABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\ud800-\udfff]/gu;

const escaped = (text: string): string => text.replace(UNWRITABLE, "\ufffd").replace(/[&<>"']/g, (mark) => ESCAPES[mark]!);

/** A thousandth of a pixel is less than any renderer shows. */
export const rounded = (value: number): string => String(Math.round(value * 1000) / 1000 || 0);

const PAINTS: ReadonlySet<string> = new Set(["fill", "stroke"]);
/** A name, a hexadecimal colour or a colour function; `url()` would load a paint from elsewhere, `var()` depend on the page. */
const COLOR = /^(?:#[0-9a-f]+|[a-z]+|[a-z-]+\([-a-z0-9.,%/ #()+]*\))$/i;
const LOADS = /(?:url|var|image)\s*\(/i;

export class PaintRefused extends Error {}

function valueOf(name: string, value: string | number): string {
  if (typeof value === "number") return rounded(value);
  if (PAINTS.has(name) && (!COLOR.test(value.trim()) || LOADS.test(value))) throw new PaintRefused(`${JSON.stringify(value)} is no colour a picture can be painted in.`);
  return escaped(value);
}

/** An element with markup inside it, with a text, or with nothing. */
export function element(name: string, attributes: Attributes, inside?: string | { readonly text: string }): string {
  let open = `<${name}`;
  for (const [key, value] of Object.entries(attributes)) if (value !== undefined) open += ` ${key}="${valueOf(key, value)}"`;
  const content = typeof inside === "object" ? escaped(inside.text) : (inside ?? "");
  return content === "" ? `${open}/>` : `${open}>${content}</${name}>`;
}

export interface Picture {
  readonly width: number;
  readonly height: number;
  readonly family: string;
  readonly fontSize: number;
  readonly title?: string;
  readonly description?: string;
}

/** The document around a drawing: one image to a screen reader, read by its title and its description. */
export function picture({ width, height, family, fontSize, title, description }: Picture, drawing: string): string {
  const said = [
    [title, "title"],
    [description, "desc"],
  ].map(([text, name]) => (text ? element(name!, {}, { text }) : ""));
  return element(
    "svg",
    { xmlns: "http://www.w3.org/2000/svg", width, height, viewBox: `0 0 ${rounded(width)} ${rounded(height)}`, role: "img", "font-family": family, "font-size": fontSize },
    said.join("") + drawing,
  );
}
