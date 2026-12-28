import { CelEnvironment, CelEvaluationError, celResultToPlainJson, registerFunctionCatalog } from "@telorun/cel";
import { formatMessage, isTextRecord, readMessage, type ApplicationTranslations, type CelCostBudget, type Message, type MessageValue, type TextRecord } from "@telorun/sdk";
import { isMapping } from "./document-text.js";

/** A delegated value: an expression over the roots where it is written, or one already fixed. */
type Binding = { readonly expression: string } | { readonly value: unknown };

let environment: CelEnvironment | undefined;

/** The functions `Ui.Renderer` gives an expression a page evaluates. */
function renderer(): CelEnvironment {
  if (environment) return environment;
  environment = new CelEnvironment({ unlistedVariablesAreDyn: true });
  registerFunctionCatalog(environment, {
    libraries: { base64: 1, json: 1 },
    handlers: {
      base64Encode: (value) => Buffer.from(value, "utf8").toString("base64"),
      base64Decode: (value) => Buffer.from(value, "base64").toString("utf8"),
      json: (value) => JSON.stringify(celResultToPlainJson(value)) ?? "null",
    },
  });
  return environment;
}

/** A text that takes no values, whole: its context and language say which translation is its own. */
export function wholeText(text: unknown): TextRecord {
  if (!isTextRecord(text)) throw new Error(`A dashboard's text is ${JSON.stringify(text)}, which is no text.`);
  return text;
}

/** The language a caller asks for, else the application's own, English where it names none. */
export function languageOf(locale: string | null | undefined, { fallback }: ApplicationTranslations): string {
  return locale ?? (fallback === "und" ? "en" : fallback);
}

function messageIn(text: TextRecord["text"]): Message {
  const read = readMessage(text);
  if (!read.ok) throw new Error(`${JSON.stringify(text)} is no message: ${read.problems.map(({ message }) => message).join("; ")}.`);
  return read.message;
}

/** Writes the texts of a dashboard as a page would, in one language. */
export class TextWriter {
  constructor(
    private readonly translations: ApplicationTranslations,
    private readonly lang: string,
  ) {}

  /**
   * A title, description or note over what is bound where it stands, within what
   * its expressions may cost. A value no message takes, such as null, fails it as on a page.
   */
  write(text: unknown, roots: Readonly<Record<string, unknown>>, costBudget?: CelCostBudget): string {
    const bound = !isTextRecord(text) && isMapping(text) ? (text as { text: TextRecord; values: Record<string, Binding> }) : undefined;
    const { message, lang } = this.translated(wholeText(bound?.text ?? text));
    const values = Object.entries(bound?.values ?? {}).map(([name, value]) => [name, valueOf(value, roots, costBudget) as MessageValue] as const);
    return formatMessage(message, lang, Object.fromEntries(values));
  }

  /** The words the application's translations have for a text, with the language they are in. */
  translated(record: TextRecord): { readonly message: Message; readonly lang: string } {
    const { text, lang } = this.translations.translate(this.lang, record);
    return { message: messageIn(text), lang };
  }
}

function valueOf(binding: Binding, roots: Readonly<Record<string, unknown>>, costBudget: CelCostBudget | undefined): unknown {
  if (!("expression" in binding)) return binding.value;
  try {
    return renderer().compile(binding.expression).evaluate({ ...roots }, { costBudget });
  } catch (error) {
    if (!(error instanceof CelEvaluationError) || error.code === "cost_budget_exhausted") throw error;
    // As the runtime words the same failure of a query.
    throw new Error(`Expression !cel ${JSON.stringify(binding.expression)} failed: ${error.message}`, { cause: error });
  }
}
