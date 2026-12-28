/**
 * What the data generators read alike: the pinned CLDR release, the languages whose data
 * the module carries, and CLDR's locale inheritance.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

export const CLDR_VERSION = "48.2.0";

/** Every writer carries these languages, their regional variants included. */
export const LANGUAGES = ["de", "en", "es", "fr", "hi", "it", "ja", "ko", "nl", "pl", "pt", "ru", "tr", "uk", "zh"];

export const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

export const packageDir = (name) => {
  const dir = dirname(require.resolve(`${name}/package.json`));
  const { version } = readJson(join(dir, "package.json"));
  if (version !== CLDR_VERSION) throw new Error(`${name} is ${version}; the data is pinned to ${CLDR_VERSION}.`);
  return dir;
};

export const coreDir = packageDir("cldr-core");

const license = readFileSync(join(coreDir, "LICENSE"), "utf8");
if (license.includes("*/")) throw new Error("The LICENSE text holds */ and cannot sit in a /*! */ notice.");
export const licenseNotice = license
  .trimEnd()
  .split("\n")
  .map((line) => ` * ${line}`.trimEnd())
  .join("\n");

export const sorted = (object) =>
  Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const likelySubtags = readJson(join(coreDir, "supplemental", "likelySubtags.json")).supplemental.likelySubtags;

export function rootName(tag) {
  return tag === "und" ? "root" : tag.toLowerCase();
}

// Parent locales, as @telorun/message-format walks them.
const parentLocales = readJson(join(coreDir, "supplemental", "parentLocales.json")).supplemental.parentLocales;
const parents = Object.fromEntries(
  Object.entries(parentLocales.parentLocale).map(([tag, parent]) => [tag.toLowerCase(), rootName(parent)]),
);

export function parentOf(tag) {
  if (tag === "root") return undefined;
  if (parents[tag] !== undefined) return parents[tag];
  const subtags = tag.split("-");
  if (subtags.length === 2 && /^[a-z]{4}$/.test(subtags[1])) {
    if (likelySubtags[subtags[0]]?.split("-")[1]?.toLowerCase() !== subtags[1]) return "root";
  }
  return subtags.length > 1 ? subtags.slice(0, -1).join("-") : "root";
}
