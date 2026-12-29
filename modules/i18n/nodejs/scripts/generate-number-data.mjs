/**
 * Writes `src/number-cldr-data.ts` from the exact-pinned `cldr-core`, `cldr-numbers-full`
 * and `cldr-units-full` devDependencies, copying CLDR's values verbatim: what writing a
 * percentage, an amount of money, a size in bytes, a duration and a short form needs, for
 * the root locale and every locale of the languages below. A locale holds only what differs
 * from what its parent resolves to, a currency symbol by currency.
 *
 * `--check` writes nothing and fails when the tracked file differs from what would be
 * written, or when the `unit` values of `NumberFormat` in `telo.yaml` are not the three
 * measures and every currency CLDR records as tender today.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLDR_VERSION,
  LANGUAGES,
  coreDir,
  licenseNotice,
  packageDir,
  parentOf,
  readJson,
  rootName,
  same,
  sorted,
} from "./cldr-source.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "..", "src", "number-cldr-data.ts");
const MANIFEST = join(HERE, "..", "..", "telo.yaml");
const UNITS = [
  "digital-byte",
  "digital-kilobyte",
  "digital-megabyte",
  "digital-gigabyte",
  "digital-terabyte",
  "digital-petabyte",
  "duration-nanosecond",
  "duration-microsecond",
  "duration-millisecond",
  "duration-second",
  "duration-minute",
  "duration-hour",
  "duration-day",
];
const CATEGORIES = ["zero", "one", "two", "few", "many", "other"];

const numbersDir = packageDir("cldr-numbers-full");
const unitsDir = packageDir("cldr-units-full");

// Currencies: which are tender today, and the fraction digits of each.
const currencyData = readJson(join(coreDir, "supplemental", "currencyData.json")).supplemental.currencyData;
const tender = new Set();
for (const entries of Object.values(currencyData.region)) {
  for (const entry of entries) {
    for (const [code, use] of Object.entries(entry)) if (!use._to && use._tender !== "false") tender.add(code);
  }
}
const currencies = [...tender].sort();
const defaultDigits = Number(currencyData.fractions.DEFAULT._digits);
const currencyDigits = sorted(
  Object.fromEntries(
    Object.entries(currencyData.fractions)
      .filter(([code, entry]) => code !== "DEFAULT" && Number(entry._digits) !== defaultDigits)
      .map(([code, entry]) => [code, Number(entry._digits)]),
  ),
);

/** `{ "1000-count-one": pattern }` as `{ "3": pattern | { one, other } }`. */
function compactPatterns(written, at) {
  const byMagnitude = {};
  for (const [key, pattern] of Object.entries(written)) {
    const match = /^(1(0*))-count-(zero|one|two|few|many|other|0|1)$/.exec(key);
    if (!match) {
      if (key.includes("-alt-")) continue;
      throw new Error(`${at}: ${key} is no compact pattern key.`);
    }
    (byMagnitude[match[2].length] ??= {})[match[3]] = pattern;
  }
  return Object.fromEntries(
    Object.entries(byMagnitude).map(([magnitude, forms]) => {
      if (forms.other === undefined) throw new Error(`${at}: 10^${magnitude} has no other form.`);
      return [magnitude, Object.values(forms).every((form) => form === forms.other) ? forms.other : forms];
    }),
  );
}

function localeData(dir) {
  const numbers = Object.values(readJson(join(numbersDir, "main", dir, "numbers.json")).main)[0].numbers;
  const system = numbers.defaultNumberingSystem;
  const symbols = numbers[`symbols-numberSystem-${system}`];
  const currency = numbers[`currencyFormats-numberSystem-${system}`];
  const units = Object.values(readJson(join(unitsDir, "main", dir, "units.json")).main)[0].units.short;
  const names = Object.values(readJson(join(numbersDir, "main", dir, "currencies.json")).main)[0].numbers.currencies;
  const data = {
    percent: numbers[`percentFormats-numberSystem-${system}`].standard,
    percentSign: symbols.percentSign,
    currency: currency.standard,
    // Put between a currency symbol ending, or starting, in a letter and the number beside it.
    spaceAfterSymbol: currency.currencySpacing.afterCurrency.insertBetween,
    spaceBeforeSymbol: currency.currencySpacing.beforeCurrency.insertBetween,
    currencyDecimal: symbols.currencyDecimal ?? null,
    currencyGroup: symbols.currencyGroup ?? null,
    infinity: symbols.infinity,
    nan: symbols.nan,
    compact: compactPatterns(numbers[`decimalFormats-numberSystem-${system}`].short.decimalFormat, dir),
    currencyCompact: compactPatterns(currency.short.standard, dir),
    units: Object.fromEntries(
      UNITS.map((unit) => {
        const forms = {};
        for (const category of CATEGORIES) {
          const pattern = units[unit]?.[`unitPattern-count-${category}`];
          if (pattern !== undefined) forms[category] = pattern;
        }
        if (forms.other === undefined) throw new Error(`${dir}: ${unit} has no other form.`);
        return [unit.slice(unit.indexOf("-") + 1), forms];
      }),
    ),
    currencies: {},
  };
  for (const code of currencies) {
    const entry = names[code] ?? {};
    const written = { symbol: entry.symbol ?? code };
    for (const key of ["pattern", "decimal", "group"]) if (entry[key] !== undefined) written[key] = entry[key];
    data.currencies[code] = Object.keys(written).length === 1 ? written.symbol : written;
  }
  return data;
}

const full = {};
for (const dir of readdirSync(join(numbersDir, "main"))) {
  const tag = rootName(dir);
  if (tag === "root" || LANGUAGES.includes(tag.split("-")[0])) full[tag] = localeData(dir);
}
if (!full.root) throw new Error("cldr-numbers-full holds no root (und) locale.");

/** What `tag` reads from `table`: every entry along its chain, the nearest winning. */
function resolved(table, tag) {
  const chain = [];
  for (let at = tag; at !== undefined; at = parentOf(at)) if (table[at]) chain.unshift(table[at]);
  return chain.reduce((merged, entry) => ({ ...merged, ...entry, currencies: { ...merged.currencies, ...entry.currencies } }), {
    currencies: {},
  });
}

const depth = (tag) => (tag === "root" ? 0 : 1 + depth(parentOf(tag)));
const locales = {};
for (const tag of Object.keys(full).sort((a, b) => depth(a) - depth(b))) {
  const inherited = tag === "root" ? { currencies: {} } : resolved(locales, parentOf(tag));
  const own = {};
  for (const [key, value] of Object.entries(full[tag])) {
    if (key !== "currencies" && !same(inherited[key], value)) own[key] = value;
  }
  const changed = Object.entries(full[tag].currencies).filter(
    // At the root a currency written as its own code is what an absent one reads as.
    ([code, value]) => !same(inherited.currencies[code] ?? code, value),
  );
  if (changed.length > 0) own.currencies = Object.fromEntries(changed);
  if (Object.keys(own).length > 0) locales[tag] = own;
}
for (const [tag, data] of Object.entries(full)) {
  const read = resolved(locales, tag);
  for (const [key, value] of Object.entries(data)) {
    const ok =
      key === "currencies"
        ? Object.entries(value).every(([code, written]) => same(read.currencies[code] ?? code, written))
        : same(read[key], value);
    if (!ok) throw new Error(`${tag} resolves differently once inherited values are omitted: ${key}.`);
  }
}

const literal = (value) => JSON.stringify(value);
const module = `/*!
 * Generated by scripts/generate-number-data.mjs from CLDR ${CLDR_VERSION}. Never edit by hand.
 *
${licenseNotice}
 */
import type { NumberLocaleEntry } from "./number-locale.js";

export const CURRENCY_DEFAULT_DIGITS = ${defaultDigits};

export const CURRENCY_DIGITS: Readonly<Record<string, number>> = ${literal(currencyDigits)};

export const NUMBER_LOCALES: Readonly<Record<string, Partial<NumberLocaleEntry>>> = {
${Object.entries(sorted(locales))
  .map(([tag, entry]) => `  ${literal(tag)}: ${literal(entry)},`)
  .join("\n")}
};
`;

if (process.argv.includes("--check")) {
  const problems = [];
  if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== module) {
    problems.push(`src/number-cldr-data.ts differs from CLDR ${CLDR_VERSION}; run the generate:number-data script.`);
  }
  const shape = readFileSync(MANIFEST, "utf8").split("metadata: { name: NumberFormat }")[1];
  const listed = shape?.match(/enum: \[([^\]]*)\]/)?.[1].split(",").map((item) => item.trim()).filter(Boolean);
  const expected = ["percent", "bytes", "duration", ...currencies];
  if (!same(listed, expected)) problems.push(`telo.yaml: the unit values of NumberFormat must be [${expected.join(", ")}].`);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`src/number-cldr-data.ts and the NumberFormat units are CLDR ${CLDR_VERSION}.`);
} else {
  writeFileSync(OUT, module);
  console.log(`wrote src/number-cldr-data.ts: ${Object.keys(locales).length} of ${Object.keys(full).length} locales.`);
}
