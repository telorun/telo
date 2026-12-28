/**
 * The number writer behind `I18n.NumberFormat`: a format and a language compiled once,
 * then each number written from the pinned CLDR data, with no `Intl`, so every runtime
 * answers the same text. Rounding is half-to-even on the number's decimal digits.
 */

import { isCelUint, type CelUint } from "@telorun/cel";
import { formatDecimal, pluralCategoryOfDecimal, type DecimalStyle, type FormattedDecimal } from "@telorun/message-format";
import { currencyDigits, currencyEntry, numberLocale, type CompactPatterns, type PluralForms } from "./number-locale.js";
import { signedAffixes, type PatternSigns, type SignedAffixes } from "./number-pattern.js";

/** `I18n.NumberFormat` as a writer takes it: `suffix` already in the reader's language. */
export interface NumberFormat {
  readonly unit?: string;
  readonly decimals?: number | bigint;
  readonly compact?: boolean;
  readonly suffix?: string;
}

export type NumberFormatValue = number | bigint | CelUint | null | undefined;

export type NumberWriter = (value: NumberFormatValue) => string;

type Value = number | bigint;

const CURRENCY_CODE = /^[A-Z]{3}$/;
const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte", "petabyte"];

interface TimeUnit {
  readonly unit: string;
  /** How many seconds one of it holds, from which it is the unit chosen. */
  readonly seconds: number;
  /** A power of ten below a second, or the divisor above it. */
  readonly shift: number;
  readonly divisor: number;
}

const TIME_UNITS: readonly TimeUnit[] = [
  { unit: "nanosecond", seconds: 0, shift: 9, divisor: 1 },
  { unit: "microsecond", seconds: 1e-6, shift: 6, divisor: 1 },
  { unit: "millisecond", seconds: 1e-3, shift: 3, divisor: 1 },
  { unit: "second", seconds: 1, shift: 0, divisor: 1 },
  { unit: "minute", seconds: 60, shift: 0, divisor: 60 },
  { unit: "hour", seconds: 3600, shift: 0, divisor: 3600 },
  { unit: "day", seconds: 86400, shift: 0, divisor: 86400 },
];
const SECOND = 3;

/** Deeper than the shortest decimal of any double, so nothing is rounded away. */
const EXACT_DIGITS = 400;

/** The power of ten of the first significant digit of ASCII digits; 0 for zero. */
function magnitudeOf(digits: string): number {
  const [integer, fraction = ""] = digits.split(".");
  if (integer !== "0") return integer.length - 1;
  const first = fraction.search(/[1-9]/);
  return first === -1 ? 0 : -(first + 1);
}

function form(forms: PluralForms, digits: string, lang: string): string {
  return (digits === "0" || digits === "1" ? forms[digits] : undefined) ?? forms[pluralCategoryOfDecimal(digits, lang)] ?? forms.other;
}

function checkedFormat(format: NumberFormat): { decimals: number | undefined; currency: string | undefined } {
  const { unit } = format;
  const measure = unit === undefined || unit === "percent" || unit === "bytes" || unit === "duration";
  if (!measure && !CURRENCY_CODE.test(unit)) {
    throw new RangeError(`the unit ${JSON.stringify(unit)} is not percent, bytes, duration or a currency code`);
  }
  const decimals = format.decimals === undefined ? undefined : Number(format.decimals);
  if (decimals !== undefined && !(Number.isInteger(decimals) && decimals >= 0 && decimals <= 20)) {
    throw new RangeError(`decimals is a whole number from 0 to 20, not ${String(format.decimals)}`);
  }
  return { decimals, currency: measure ? undefined : unit };
}

/** The fraction digits written: the format's own, else the range given. */
function fraction(decimals: number | undefined, minimum: number, maximum: number) {
  return { minimumFractionDigits: decimals ?? minimum, maximumFractionDigits: decimals ?? maximum };
}

export function compileNumberFormat(format: NumberFormat, locale: string): NumberWriter {
  const { decimals, currency } = checkedFormat(format);
  const { unit, compact = false, suffix = "" } = format;
  const data = numberLocale(locale);
  const { minusSign } = formatDecimal(0, locale, fraction(0, 0, 0));
  const write = (value: Value, style: DecimalStyle): FormattedDecimal => formatDecimal(value, locale, style);

  const measured =
    unit === "bytes" ? writeBytes : unit === "duration" ? writeDuration : compileAmount(currency, unit === "percent");

  return (value) => {
    if (value === null || value === undefined) return "";
    const number = isCelUint(value) ? value.value : value;
    if (typeof number !== "bigint" && typeof number !== "number") {
      throw new TypeError(`a number format writes a number, not a ${typeof number}`);
    }
    if (typeof number === "number" && !Number.isFinite(number)) {
      if (Number.isNaN(number)) return data.nan;
      return (number < 0 ? minusSign : "") + data.infinity;
    }
    return measured(number) + suffix;
  };

  function unitText(name: string, written: FormattedDecimal): string {
    const pattern = form(data.units[name], written.digits, locale);
    return pattern.replace("{0}", (written.negative ? written.minusSign : "") + written.text);
  }

  function writeBytes(value: Value): string {
    let step = Math.max(0, Math.min(BYTE_UNITS.length - 1, Math.floor(magnitudeOf(exactDigits(value, 0)) / 3)));
    for (;;) {
      const written = write(value, { shift: -3 * step, ...fraction(decimals, 0, 1) });
      // Rounding can reach the next unit: 999.96 kB is 1 MB.
      if (magnitudeOf(written.digits) < 3 || step === BYTE_UNITS.length - 1) return unitText(BYTE_UNITS[step], written);
      step += 1;
    }
  }

  function writeDuration(value: Value): string {
    const seconds = Math.abs(Number(value));
    let step = SECOND;
    if (seconds > 0) {
      step = 0;
      while (step + 1 < TIME_UNITS.length && seconds >= TIME_UNITS[step + 1].seconds) step += 1;
    }
    for (;;) {
      const { unit: name, shift, divisor } = TIME_UNITS[step];
      const amount = divisor === 1 ? value : Number(value) / divisor;
      const written = write(amount, { shift, ...fraction(decimals, 0, 1) });
      const next = TIME_UNITS[step + 1];
      // Rounding can reach the next unit: 59.96 s is 1 min.
      const ceiling = next === undefined ? Infinity : step < SECOND ? 1000 : next.seconds / TIME_UNITS[step].seconds;
      if (Number(written.digits) < ceiling) return unitText(name, written);
      step += 1;
    }
  }

  function exactDigits(value: Value, shift: number): string {
    return write(value, { shift, ...fraction(undefined, 0, EXACT_DIGITS) }).digits;
  }

  /** A plain number, a percentage or an amount of money: the three a short form applies to. */
  function compileAmount(code: string | undefined, percent: boolean): (value: Value) => string {
    const entry = code === undefined ? undefined : currencyEntry(data, code);
    const signs: PatternSigns = {
      currency: entry?.symbol,
      percent: data.percentSign,
      minus: minusSign,
      spaceAfterCurrency: data.spaceAfterSymbol,
      spaceBeforeCurrency: data.spaceBeforeSymbol,
    };
    const shift = percent ? 2 : 0;
    const pattern = entry ? (entry.pattern ?? data.currency) : percent ? data.percent : undefined;
    const around: SignedAffixes | undefined = pattern === undefined ? undefined : signedAffixes(pattern, signs);
    const separators = entry
      ? {
          decimal: entry.decimal ?? data.currencyDecimal ?? undefined,
          group: entry.group ?? data.currencyGroup ?? undefined,
        }
      : {};
    const grouping = around ? { pattern: around.body.replace(/\..*$/, "") } : {};
    const wrap = (negative: boolean, text: string): string => {
      if (!around) return (negative ? minusSign : "") + text;
      const { prefix, suffix: after } = negative ? around.negative : around.positive;
      return prefix + text + after;
    };

    if (!compact) {
      const digits = code !== undefined ? currencyDigits(code) : 0;
      const style: DecimalStyle = {
        shift,
        ...fraction(decimals, digits, code === undefined && !percent ? 3 : digits),
        ...separators,
        ...grouping,
      };
      return (value) => {
        const written = write(value, style);
        return wrap(written.negative, written.text);
      };
    }

    const table: CompactPatterns = entry ? data.currencyCompact : data.compact;
    const largest = Math.max(...Object.keys(table).map(Number));
    const shortened = new Map<string, SignedAffixes>();
    const affixesOf = (written: string): SignedAffixes => {
      let found = shortened.get(written);
      if (!found) shortened.set(written, (found = signedAffixes(written, signs)));
      return found;
    };
    // Two significant digits at least, and never fewer than the whole number.
    const shortDigits = (value: Value, scale: number): FormattedDecimal => {
      const magnitude = magnitudeOf(exactDigits(value, scale));
      return write(value, {
        shift: scale,
        ...fraction(decimals, 0, Math.max(0, 1 - magnitude)),
        ...separators,
        ...grouping,
        minimumGroupingDigits: 2,
      });
    };

    return (value) => {
      // The magnitude of the value as it rounds, so 999.5 is already a thousand.
      let magnitude = magnitudeOf(shortDigits(value, shift).digits);
      for (;;) {
        const at = Math.min(magnitude, largest);
        const forms = table[at];
        if (forms === undefined) break;
        const { zeros } = affixesOf(typeof forms === "string" ? forms : forms.other).positive;
        // A pattern with no number to scale ("0") leaves the number written whole.
        if (forms === "0" || zeros === 0) break;
        const power = at - zeros + 1;
        const written = shortDigits(value, shift - power);
        // Rounding can reach the next form: 999 950 is 1M, not 1000K.
        const reached = magnitudeOf(written.digits) + power;
        if (reached > magnitude) {
          magnitude = reached;
          continue;
        }
        const chosen = typeof forms === "string" ? forms : form(forms, written.digits, locale);
        if (chosen === "0") break;
        const short = affixesOf(chosen).positive;
        const body = short.prefix + (short.zeros === 0 ? "" : written.text) + short.suffix;
        // A currency's short form carries the sign itself; a percentage's goes around it.
        if (entry) return (written.negative ? minusSign : "") + body;
        return wrap(written.negative, body);
      }
      const written = shortDigits(value, shift);
      return wrap(written.negative, written.text);
    };
  }
}
