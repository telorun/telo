import { describe, expect, it } from "vitest";
import { messageOf, wordedKinds } from "../src/form-words.js";
import { kindsOfDashboards, loadModule } from "./dashboard-kinds.js";

/** Every word of the kinds a saved dashboard may hold, and each value a field of theirs offers, as `/kinds` hands them to be translated. */
async function wordsOfKinds(): Promise<{ texts: Set<string>; choices: Set<string> }> {
  const kinds = await kindsOfDashboards();
  const [texts, choices] = [new Set<string>(), new Set<string>()];
  wordedKinds(kinds, { text: (written) => (texts.add(messageOf(written)), written), choice: (place, value) => (choices.add(`${place}: ${value}`), value) });
  return { texts, choices };
}

/** An ISO 4217 code is the name of its currency everywhere. */
const isCurrency = (choice: string): boolean => /^unit: [A-Z]{3}$/.test(choice);

describe("the words of the editor's forms", () => {
  // It analyses the whole of `dashboard`.
  it("are declared, and translated into every language the module ships", { timeout: 300_000 }, async () => {
    const { texts, choices } = await wordsOfKinds();
    const { owner, partials } = (await loadModule("dashboard-ui")).entry;
    const api = owner.manifests.find((each) => each?.kind === "Telo.Definition" && each.metadata.name === "Api") as unknown as { resources: { kind: string }[] };
    const written = api.resources.find(({ kind }) => kind === "Self.ReadKinds") as unknown as { words: string[]; choices: Record<string, Record<string, string>> };
    const declared = { words: new Set(written.words), choices: new Map<string, string>(Object.entries(written.choices).flatMap(([place, values]) => Object.entries(values).map(([value, words]) => [`${place}: ${value}`, words] as const))) };
    expect({ undeclared: [...texts].filter((text) => !declared.words.has(text)), unused: [...declared.words].filter((text) => !texts.has(text)) }).toEqual({ undeclared: [], unused: [] });
    expect({ undeclared: [...choices].filter((choice) => !isCurrency(choice) && !declared.choices.has(choice)), unused: [...declared.choices.keys()].filter((choice) => !choices.has(choice)) }).toEqual({ undeclared: [], unused: [] });
    const catalogs = partials.flatMap(({ manifests }) => manifests).filter((each) => each?.kind === "Telo.TextTranslations") as unknown as { lang: string; texts: { text: string; context?: string }[] }[];
    const words = [...declared.words, ...declared.choices.values()];
    const lacking = ({ texts: known }: (typeof catalogs)[number]) => words.filter((text) => !known.some((each) => each.text === text && each.context == null));
    expect(Object.fromEntries(catalogs.map((catalog) => [catalog.lang, lacking(catalog)]))).toEqual(Object.fromEntries(["de", "es", "fr", "hi", "it", "ja", "ko", "nl", "pl", "pt", "ru", "tr", "uk", "zh"].map((lang) => [lang, []])));
  });
});
