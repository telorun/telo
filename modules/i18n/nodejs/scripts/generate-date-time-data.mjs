/**
 * Writes `src/date-time-cldr-data.ts` from the exact-pinned `cldr-core` and `cldr-dates-full`
 * devDependencies, copying CLDR's values verbatim: what the closed list of `DateTimeFields`
 * needs of the Gregorian calendar, for every locale of the languages the module carries. A
 * locale holds only what differs from what its parent resolves to.
 *
 * `--check` writes nothing and fails when the tracked file differs from what would be written.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLDR_VERSION,
  LANGUAGES,
  coreDir,
  licenseNotice,
  likelySubtags,
  packageDir,
  parentOf,
  readJson,
  rootName,
  same,
  sorted,
} from "./cldr-source.mjs";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "date-time-cldr-data.ts");
const datesDir = packageDir("cldr-dates-full");

/** The CLDR skeleton behind each pattern the writer reads. */
const SKELETONS = ["y", "MMM", "MMMd", "yMMMd", "hm", "Hm", "hms", "Hms"];
/** The pattern fields the writer writes; a pattern asking for another fails the generation. */
const FIELDS = /^(y|M|MM|MMM|L|LL|LLL|d|dd|h|hh|H|HH|K|KK|m|mm|s|ss|a|B)$/;
const MONTHS = Array.from({ length: 12 }, (_, index) => String(index + 1));

function checkPattern(pattern, at) {
  if (typeof pattern !== "string") throw new Error(`${at} is missing.`);
  for (const [field] of pattern.replace(/'[^']*'/g, "").matchAll(/([a-zA-Z])\1*/g)) {
    if (!FIELDS.test(field)) throw new Error(`${at}: the writer writes no field "${field}" (${pattern}).`);
  }
  return pattern;
}

function localeData(dir) {
  const calendar = Object.values(readJson(join(datesDir, "main", dir, "ca-gregorian.json")).main)[0].dates.calendars
    .gregorian;
  const available = calendar.dateTimeFormats.availableFormats;
  const data = Object.fromEntries(
    SKELETONS.map((skeleton) => [skeleton, checkPattern(available[skeleton], `${dir}: ${skeleton}`)]),
  );
  // A date beside a time that names a point in it, without the words ("at") of the longer form.
  data.dateTime = calendar["dateTimeFormats-atTime"].standard.medium;
  data.months = MONTHS.map((month) => calendar.months.format.abbreviated[month]);
  data.standAloneMonths = MONTHS.map((month) => calendar.months["stand-alone"].abbreviated[month]);
  const periods = calendar.dayPeriods.format.abbreviated;
  data.am = periods.am;
  data.pm = periods.pm;
  if (["hm", "hms"].some((skeleton) => data[skeleton].includes("B"))) {
    data.dayPeriods = sorted(Object.fromEntries(Object.entries(periods).filter(([name]) => !name.includes("-alt-"))));
  }
  return data;
}

const full = {};
for (const dir of readdirSync(join(datesDir, "main"))) {
  if (!LANGUAGES.includes(dir.split("-")[0])) continue;
  const data = localeData(dir);
  // A locale CLDR has not filled holds the root's numbered months (`M03`): it has no data.
  if (data.months[2] !== "M03") full[rootName(dir)] = data;
}
for (const language of LANGUAGES) if (!full[language]) throw new Error(`cldr-dates-full holds no ${language}.`);

/** What `tag` reads from `table`: every entry along its chain, the nearest winning. */
function resolved(table, tag) {
  const chain = [];
  for (let at = tag; at !== undefined; at = parentOf(at)) if (table[at]) chain.unshift(table[at]);
  return Object.assign({}, ...chain);
}

const depth = (tag) => (tag === "root" ? 0 : 1 + depth(parentOf(tag)));
const locales = {};
for (const tag of Object.keys(full).sort((a, b) => depth(a) - depth(b))) {
  const inherited = resolved(locales, parentOf(tag));
  const own = Object.fromEntries(Object.entries(full[tag]).filter(([key, value]) => !same(inherited[key], value)));
  if (Object.keys(own).length > 0) locales[tag] = own;
}
for (const [tag, data] of Object.entries(full)) {
  const read = resolved(locales, tag);
  for (const [key, value] of Object.entries(data)) {
    if (!same(read[key], value)) throw new Error(`${tag} resolves differently once inherited values are omitted: ${key}.`);
  }
}

// The hour cycle of a region (`h` is a 12-hour clock), and of a language in one where CLDR says.
const timeData = readJson(join(coreDir, "supplemental", "timeData.json")).supplemental.timeData;
const hourCycles = {};
for (const [key, entry] of Object.entries(timeData)) {
  const [language, region] = key.includes("_") ? key.split("_") : [undefined, key];
  if (language !== undefined && !LANGUAGES.includes(language)) continue;
  if (entry._preferred !== "h" && entry._preferred !== "H") throw new Error(`timeData ${key} prefers ${entry._preferred}.`);
  hourCycles[key.toLowerCase().replace("_", "-")] = entry._preferred;
}

// The region a language, or a language in a script, is likely spoken in, and the script a
// language is likely written in where the region says another than the language alone.
const likelyRegions = {};
const likelyScripts = {};
for (const [tag, likely] of Object.entries(likelySubtags)) {
  const subtags = tag.split("-");
  if (!LANGUAGES.includes(subtags[0])) continue;
  const [, script, region] = likely.split("-");
  if (subtags.length === 1 || (subtags.length === 2 && subtags[1].length === 4)) {
    likelyRegions[tag.toLowerCase()] = region;
  } else if (subtags.length === 2 && script !== likelySubtags[subtags[0]].split("-")[1]) {
    likelyScripts[tag.toLowerCase()] = script.toLowerCase();
  }
}

// When each flexible day period of a language holds, in minutes of the day.
const ruleSet = readJson(join(coreDir, "supplemental", "dayPeriods.json")).supplemental.dayPeriodRuleSet;
const minutes = (time) => {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
};
const dayPeriodRules = {};
for (const [tag, data] of Object.entries(full)) {
  const language = tag.split("-")[0];
  if (data.dayPeriods === undefined || dayPeriodRules[language]) continue;
  dayPeriodRules[language] = sorted(
    Object.fromEntries(
      Object.entries(ruleSet[language]).map(([name, rule]) => [
        name,
        rule._at !== undefined ? [minutes(rule._at)] : [minutes(rule._from), minutes(rule._before)],
      ]),
    ),
  );
}

const literal = (value) => JSON.stringify(value);
const table = (object) =>
  `{\n${Object.entries(sorted(object))
    .map(([key, value]) => `  ${literal(key)}: ${literal(value)},`)
    .join("\n")}\n}`;
const module = `/*!
 * Generated by scripts/generate-date-time-data.mjs from CLDR ${CLDR_VERSION}. Never edit by hand.
 *
${licenseNotice}
 */
import type { DateTimeLocaleEntry, DayPeriodRules } from "./date-time-locale.js";

export const HOUR_CYCLES: Readonly<Record<string, "h" | "H">> = ${literal(sorted(hourCycles))};

export const LIKELY_REGIONS: Readonly<Record<string, string>> = ${literal(sorted(likelyRegions))};

export const LIKELY_SCRIPTS: Readonly<Record<string, string>> = ${literal(sorted(likelyScripts))};

export const DAY_PERIOD_RULES: Readonly<Record<string, DayPeriodRules>> = ${literal(dayPeriodRules)};

export const DATE_TIME_LOCALES: Readonly<Record<string, Partial<DateTimeLocaleEntry>>> = ${table(locales)};
`;

if (process.argv.includes("--check")) {
  if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== module) {
    console.error(`src/date-time-cldr-data.ts differs from CLDR ${CLDR_VERSION}; run the generate:date-time-data script.`);
    process.exit(1);
  }
  console.log(`src/date-time-cldr-data.ts is CLDR ${CLDR_VERSION}.`);
} else {
  writeFileSync(OUT, module);
  console.log(`wrote src/date-time-cldr-data.ts: ${Object.keys(locales).length} of ${Object.keys(full).length} locales.`);
}
