/**
 * The text around the number of a CLDR number pattern (`#,##0.00 ¤`, `%#,##0`,
 * `0 tys'.'`, `¤ #,##0.00;¤ -#,##0.00`): what stands before it and after it, the
 * currency sign, percent sign and minus sign still to be filled, quoted text unquoted.
 */

export interface PatternSigns {
  readonly currency?: string;
  readonly percent?: string;
  readonly minus: string;
  /** Put between a currency sign ending, or starting, in a letter and the number beside it. */
  readonly spaceAfterCurrency?: string;
  readonly spaceBeforeCurrency?: string;
}

export interface Affixes {
  readonly prefix: string;
  readonly suffix: string;
  /** How many `0` the number has; none for a pattern that is words alone. */
  readonly zeros: number;
}

export interface SignedAffixes {
  readonly positive: Affixes;
  readonly negative: Affixes;
  /** The number part as the positive subpattern writes it (`#,##0.00`). */
  readonly body: string;
}

/** A currency sign that needs a space: it ends, or starts, in no symbol and no space. */
const WORDLIKE_END = /[^\p{S}\p{Z}]$/u;
const WORDLIKE_START = /^[^\p{S}\p{Z}]/u;

interface Token {
  readonly text: string;
  readonly number?: true;
  readonly currency?: true;
}

function tokens(pattern: string, signs: PatternSigns): Token[][] {
  const subpatterns: Token[][] = [[]];
  let at = 0;
  while (at < pattern.length) {
    const current = subpatterns[subpatterns.length - 1];
    const char = pattern[at];
    if (char === "'") {
      const end = pattern.indexOf("'", at + 1);
      if (end === -1) throw new Error(`the number pattern ${JSON.stringify(pattern)} has an unclosed quote`);
      current.push({ text: end === at + 1 ? "'" : pattern.slice(at + 1, end) });
      at = end + 1;
      continue;
    }
    const number = /^[#0][#0,.]*/.exec(pattern.slice(at));
    if (number) {
      current.push({ text: number[0], number: true });
      at += number[0].length;
      continue;
    }
    if (char === ";") subpatterns.push([]);
    else if (char === "¤") current.push({ text: signs.currency ?? "", currency: true });
    else if (char === "%") current.push({ text: signs.percent ?? "%" });
    else if (char === "-") current.push({ text: signs.minus });
    else current.push({ text: char });
    at += 1;
  }
  return subpatterns;
}

function affixes(list: readonly Token[], signs: PatternSigns): Affixes {
  const index = list.findIndex((token) => token.number);
  const before = index === -1 ? list : list.slice(0, index);
  const after = index === -1 ? [] : list.slice(index + 1);
  let prefix = before.map((token) => token.text).join("");
  let suffix = after.map((token) => token.text).join("");
  if (index !== -1) {
    if (before.at(-1)?.currency && WORDLIKE_END.test(prefix)) prefix += signs.spaceAfterCurrency ?? "";
    if (after[0]?.currency && WORDLIKE_START.test(suffix)) suffix = (signs.spaceBeforeCurrency ?? "") + suffix;
  }
  const zeros = index === -1 ? 0 : list[index].text.replace(/[^0]/g, "").length;
  return { prefix, suffix, zeros };
}

export function signedAffixes(pattern: string, signs: PatternSigns): SignedAffixes {
  const [written, negated] = tokens(pattern, signs);
  const positive = affixes(written, signs);
  const negative = negated
    ? affixes(negated, signs)
    : { ...positive, prefix: signs.minus + positive.prefix };
  return { positive, negative, body: written.find((token) => token.number)?.text ?? "" };
}
