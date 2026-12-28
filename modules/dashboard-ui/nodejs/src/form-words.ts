import type { Palette } from "@telorun/dashboard";
import { formatMessage, readMessage, type TextRecord } from "@telorun/sdk";

type Schema = Readonly<Record<string, unknown>>;
const isMapping = (value: unknown): value is Schema => typeof value === "object" && value !== null && !Array.isArray(value);

/** How the words of forms are put into another language. */
export interface Wording {
  /** A title or a description. */
  text(written: string): string;
  /** What a value of the list a field at `place` offers is called. */
  choice(place: string, value: string): string;
}

/** A named shape of texts or of elements. A form shows one field for it, whose own words are its title and description. */
const SHOWN_WHOLE = /(?:Message|BoundText|Ui\.Node)$/;

/** What answers a field: its own words translated, and each of its choices beside what it is called. */
function wordedSchema(schema: unknown, place: string, wording: Wording): unknown {
  if (Array.isArray(schema)) return schema.map((each) => wordedSchema(each, place, wording));
  if (!isMapping(schema)) return schema;
  const { enum: choices, ...rest } = schema;
  const members = (value: unknown, name: (key: string) => string) => (isMapping(value) ? Object.fromEntries(Object.entries(value).map(([key, member]) => [key, wordedSchema(member, name(key), wording)])) : value);
  const words = Object.entries(rest).map(([key, value]) => {
    if (key === "title" || key === "description") return [key, typeof value === "string" ? wording.text(value) : value];
    if (key === "properties") return [key, members(value, (name) => name)];
    if (key === "$defs") return [key, isMapping(value) ? Object.fromEntries(Object.entries(value).map(([name, shape]) => [name, SHOWN_WHOLE.test(name) ? withoutWords(shape) : wordedSchema(shape, place, wording)])) : value];
    if (key === "items" || key === "additionalProperties" || key === "anyOf" || key === "allOf") return [key, wordedSchema(value, place, wording)];
    return [key, value];
  });
  if (!Array.isArray(choices)) return Object.fromEntries(words);
  const titled = choices.every((choice): choice is string => typeof choice === "string") ? { oneOf: choices.map((choice) => ({ const: choice, title: wording.choice(place, choice) })) } : { enum: choices };
  return { ...Object.fromEntries(words), ...titled };
}

function withoutWords(schema: unknown, named = false): unknown {
  if (Array.isArray(schema)) return schema.map((each) => withoutWords(each));
  if (!isMapping(schema)) return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key, value]) => named || !((key === "title" || key === "description") && typeof value === "string"))
      .map(([key, value]) => [key, withoutWords(value, key === "properties" || key === "$defs")]),
  );
}

type Kinds = Palette["kinds"];

/** The kinds of a palette with every word of theirs put into another language, a list of values answered as titled branches. */
export const wordedKinds = (kinds: Kinds, wording: Wording): Kinds =>
  kinds.map(({ title, description, schema, ...kind }) => ({
    ...kind,
    title: wording.text(title),
    ...(description !== undefined && { description: wording.text(description) }),
    schema: wordedSchema(schema, "", wording) as Record<string, unknown>,
  }));

/** The entries of a catalog, whose words are the application's: a field's title, and those of a published mark's settings. */
export const wordedEntries = ({ datasets, marks, charts }: Pick<Palette, "datasets" | "marks" | "charts">, wording: Wording): Pick<Palette, "datasets" | "marks" | "charts"> => {
  const titled = <Field extends { readonly title: string }>(field: Field): Field => ({ ...field, title: wording.text(field.title) });
  const drawn = (drawing: Palette["marks"][number]) => ({ ...drawing, props: wordedSchema(drawing.props, "", wording) as Schema });
  return {
    datasets: datasets.map(({ dimensions, measures, ...dataset }) => ({ ...dataset, dimensions: dimensions.map(titled), measures: measures.map(titled) })),
    marks: marks.map(drawn),
    charts: charts.map(drawn),
  };
};

/** A text as a message holding it: what would begin a placeholder is escaped. */
export const messageOf = (text: string): string => text.replace(/[\\{}]/g, "\\$&");

/** Every word the forms of this module's own kinds are shown with. */
export interface DeclaredWords {
  readonly words: readonly TextRecord[];
  /** What the values of a list are called, by the field offering them. */
  readonly choices: Readonly<Record<string, Readonly<Record<string, TextRecord>>>>;
}

/** The words of forms in one language, a text nothing translates staying as it is written. */
export function wordingIn(lang: string, { words, choices }: DeclaredWords, translate: (lang: string, text: TextRecord) => TextRecord): Wording {
  const declared = new Map(words.map((record) => [record.text, record]));
  const said = (record: TextRecord): string => {
    const translated = translate(lang, record);
    const message = readMessage(translated.text);
    if (!message.ok) throw new Error(`${JSON.stringify(translated.text)} is no message.`);
    return formatMessage(message.message, translated.lang, {});
  };
  return {
    text: (written) => {
      const text = messageOf(written);
      return said(declared.get(text) ?? { text, context: null, lang: "und", computed: false });
    },
    choice: (place, value) => {
      const record = choices[place]?.[value];
      // A code of a standard, such as a currency, is its own name.
      return record ? said(record) : value;
    },
  };
}
