import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";

const root = new URL("../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), "utf8");

interface Key {
  message: string;
  values: Record<string, unknown>;
}

const keys = parseAllDocuments(read("telo.yaml"), { logLevel: "silent" })
  .map((doc) => doc.toJS() as { kind: string; keys?: Record<string, Key> })
  .find((doc) => doc.kind === "Telo.KeyedTranslations")!.keys!;
const catalogs = readdirSync(new URL("translations/", root)).map(
  (file) => parse(read(`translations/${file}`), { logLevel: "silent" }) as { lang: string; messages: Record<string, string> },
);

// `telo check` reports a key nobody translated; a text that dropped its link it does not.
describe("a shipped translation of the mails", () => {
  it.each(catalogs.map(({ lang, messages }) => [lang, messages] as const))("%s keeps every placeholder", (lang, messages) => {
    const dropped = Object.entries(keys).flatMap(([key, { values }]) =>
      Object.keys(values).flatMap((name) => (messages[key]?.includes(`{$${name}}`) ? [] : [`${key}: ${name}`])),
    );
    expect(dropped).toEqual([]);
  });
});
