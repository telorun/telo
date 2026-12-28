/** The texts a layout needs measured, each once, and the widths it is then given. */

export type TextWeight = 400 | 600;

/** A text as it will be drawn: at the theme's `fontSize`, in the weight given. */
export interface TextRequest {
  readonly text: string;
  readonly weight: TextWeight;
}

/**
 * Whether SVG draws a text other than it was measured unless told to keep its spaces: at an end, more
 * than one together, or a break of the line. A renderer writes `xml:space="preserve"` on such a text.
 */
export const keepsSpaces = (text: string): boolean => /^ |  | $|[\t\r\n]/.test(text);

const ELLIPSIS = "…";

export class TextWidths {
  readonly requests: TextRequest[] = [];
  private readonly places = new Map<string, number>();
  private widths: readonly number[] = [];

  ask(text: string, weight: TextWeight = 400): void {
    const key = `${weight} ${text}`;
    if (text === "" || this.places.has(key)) return;
    this.places.set(key, this.requests.length);
    this.requests.push({ text, weight });
  }

  asked(text: string, weight: TextWeight = 400): boolean {
    return this.places.has(`${weight} ${text}`);
  }

  answer(widths: readonly number[]): void {
    if (widths.length !== this.requests.length) {
      throw new RangeError(`${this.requests.length} texts were asked for and ${widths.length} widths given`);
    }
    this.widths = widths;
  }

  width(text: string, weight: TextWeight = 400): number {
    if (text === "") return 0;
    const place = this.places.get(`${weight} ${text}`);
    if (place === undefined) throw new RangeError(`the width of ${JSON.stringify(text)} was never asked for`);
    return this.widths[place]!;
  }

  widest(texts: readonly string[], weight: TextWeight = 400): number {
    return texts.reduce((most, text) => Math.max(most, this.width(text, weight)), 0);
  }

  /** The text, or as much of its start as fits, by its average letter. */
  fit(text: string, room: number, weight: TextWeight = 400): string {
    const width = this.width(text, weight);
    if (width <= room) return text;
    const letters = Array.from(text);
    const kept = Math.floor((letters.length * Math.max(0, room)) / width) - 1;
    return kept <= 0 ? "" : letters.slice(0, kept).join("").trimEnd() + ELLIPSIS;
  }
}
