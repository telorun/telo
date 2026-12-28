/**
 * The CLDR data a number format reads in a language: the entries along the language's
 * CLDR inheritance chain, the nearest winning. A language the data does not hold reads
 * the root's; its digits, separators and plural rules are still its own, which
 * `@telorun/message-format` carries for every language.
 */

import { numberLocaleChain, type PluralCategory } from "@telorun/message-format";
import { readLanguageTag } from "./language-tag.js";
import { CURRENCY_DEFAULT_DIGITS, CURRENCY_DIGITS, NUMBER_LOCALES } from "./number-cldr-data.js";

export type PluralForms = Readonly<Partial<Record<PluralCategory | "0" | "1", string>> & { other: string }>;

/** Compact patterns by the power of ten they start at. */
export type CompactPatterns = Readonly<Record<string, string | PluralForms>>;

export type CurrencyEntry =
  | string
  | { readonly symbol: string; readonly pattern?: string; readonly decimal?: string; readonly group?: string };

export interface NumberLocaleEntry {
  readonly percent: string;
  readonly percentSign: string;
  readonly currency: string;
  readonly spaceAfterSymbol: string;
  readonly spaceBeforeSymbol: string;
  readonly currencyDecimal: string | null;
  readonly currencyGroup: string | null;
  readonly infinity: string;
  readonly nan: string;
  readonly compact: CompactPatterns;
  readonly currencyCompact: CompactPatterns;
  readonly units: Readonly<Record<string, PluralForms>>;
  readonly currencies: Readonly<Record<string, CurrencyEntry>>;
}

const resolved = new Map<string, NumberLocaleEntry>();

export function numberLocale(lang: string): NumberLocaleEntry {
  const chain = numberLocaleChain(readLanguageTag(lang).tag).filter((tag) => Object.hasOwn(NUMBER_LOCALES, tag));
  const key = chain.join(" ");
  let found = resolved.get(key);
  if (found === undefined) {
    found = chain.reduceRight(
      (merged, tag) => {
        const own = NUMBER_LOCALES[tag];
        return { ...merged, ...own, currencies: { ...merged.currencies, ...own.currencies } };
      },
      { currencies: {} } as Partial<NumberLocaleEntry>,
    ) as NumberLocaleEntry;
    resolved.set(key, found);
  }
  return found;
}

export function currencyDigits(code: string): number {
  return CURRENCY_DIGITS[code] ?? CURRENCY_DEFAULT_DIGITS;
}

export function currencyEntry(locale: NumberLocaleEntry, code: string): Exclude<CurrencyEntry, string> {
  const written = locale.currencies[code] ?? code;
  return typeof written === "string" ? { symbol: written } : written;
}
