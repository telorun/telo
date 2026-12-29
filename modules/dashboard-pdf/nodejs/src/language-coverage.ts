/** Whether a typeface can write a language at all: a sample letter of each writing system that is not Latin. */

const SCRIPTS: Readonly<Record<string, string>> = {
  arab: "ع", armn: "ա", beng: "ক", cyrl: "ж", deva: "क", ethi: "አ", geor: "ა", grek: "α", gujr: "ક", guru: "ਕ", hang: "한",
  hani: "的", hans: "的", hant: "的", hebr: "א", hira: "の", jpan: "の", kana: "ノ", khmr: "ក", knda: "ಕ", kore: "한", laoo: "ກ",
  mlym: "ക", mymr: "က", orya: "କ", sinh: "ක", taml: "க", telu: "క", thaa: "ހ", thai: "ก", tibt: "ཀ",
};

/** The languages usually written in such a system, each with that sample. */
export const LANGUAGES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries({
    cyrl: "be bg kk ky mk mn ru sr tg uk",
    grek: "el",
    arab: "ar ckb fa ps sd ug ur",
    hebr: "he yi",
    deva: "bho doi hi kok mai mr ne sa",
    beng: "as bn",
    guru: "pa",
    gujr: "gu",
    orya: "or",
    taml: "ta",
    telu: "te",
    knda: "kn",
    mlym: "ml",
    sinh: "si",
    thai: "th",
    laoo: "lo",
    mymr: "my",
    khmr: "km",
    geor: "ka",
    armn: "hy",
    ethi: "am ti",
    thaa: "dv",
    tibt: "bo dz",
    hans: "yue zh",
    jpan: "ja",
    kore: "ko",
  }).flatMap(([script, languages]) => languages.split(" ").map((language) => [language, SCRIPTS[script]!])),
);

export { SCRIPTS };

/** The letter a typeface has to hold to write in `lang`; undefined for one written in Latin, or not known here. */
export function sampleLetter(lang: string): string | undefined {
  const [language, second] = lang.toLowerCase().split("-") as [string, string?];
  // A tag naming its script says what it is written in, whatever its language usually is.
  return second?.length === 4 ? SCRIPTS[second] : LANGUAGES[language];
}
