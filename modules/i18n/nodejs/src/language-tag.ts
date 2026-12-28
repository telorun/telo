/** What a language tag names, with the script its region implies: `zh-TW` is Traditional Chinese. */

import { LIKELY_SCRIPTS } from "./date-time-cldr-data.js";

export interface LanguageTag {
  readonly language: string;
  readonly script: string | undefined;
  readonly region: string | undefined;
  /** The whole tag in lowercase, without its extensions, naming that script. */
  readonly tag: string;
}

export function readLanguageTag(locale: string): LanguageTag {
  const [language, ...rest] = locale.toLowerCase().split(/-[0-9a-z](?=-|$)/)[0]!.split("-") as [string, ...string[]];
  const written = rest.find((subtag) => /^[a-z]{4}$/.test(subtag));
  const region = rest.find((subtag) => /^([a-z]{2}|\d{3})$/.test(subtag));
  const implied = written === undefined && region !== undefined ? LIKELY_SCRIPTS[`${language}-${region}`] : undefined;
  return {
    language,
    script: written ?? implied,
    region,
    tag: [language, ...(implied === undefined ? [] : [implied]), ...rest].join("-"),
  };
}
