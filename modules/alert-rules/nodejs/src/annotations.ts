import {
  formatMessage,
  isPattern,
  readMessage,
  textValuesFromSources,
  type Message,
  type MessageSource,
  type MessageValue,
  type ResourceContext,
  type TextRecord,
} from "@telorun/sdk";
import type { Sample, SampleJudgement } from "./rule-view.js";

/** Units of formatting any annotation, however short, beside one for each part of its message. */
const ANNOTATION_COST = 8;
/** Units of formatting one number, beside one for each digit before its decimal point. */
const NUMBER_COST = 20;
/** Characters a unit reads out of a written text, and characters it writes into a formatted one. */
const CHARACTERS_READ = 8;
const CHARACTERS_WRITTEN = 16;

/** An annotation read once, and what formatting it for a sample costs before the sample's values are counted. */
interface ReadAnnotation {
  name: string;
  message: Message;
  lang: string;
  cost: number;
  /** How often the message reads each name. */
  reads: Map<string, number>;
}

/**
 * Formats a rule's annotations for each sample, in the application's fallback
 * language. Each is read once, at the first sample asked for. The work is
 * charged to `judgement` before it is done.
 */
export function annotationFormatter(
  ctx: ResourceContext,
  records: Record<string, TextRecord>,
  judgement: Pick<SampleJudgement, "charge">,
): (sample: Sample) => Record<string, string> {
  const charge = (units: number, name: string) => judgement.charge?.(units, () => `Annotation "${name}"`);
  let texts: ReadAnnotation[] | undefined;
  const readTexts = () =>
    Object.entries(records).map(([name, record]) => {
      charge(1 + Math.ceil(writtenLength(record.text) / CHARACTERS_READ), name);
      return readAnnotation(ctx, name, record);
    });
  return (sample) => {
    texts ??= readTexts();
    const values = sampleValues(sample);
    const formatted: Record<string, string> = {};
    for (const { name, message, lang, cost, reads } of texts) {
      charge(cost, name);
      let units = 0;
      for (const [placeholder, times] of reads) if (Object.hasOwn(values, placeholder)) units += times * valueCost(values[placeholder]!);
      charge(units, name);
      formatted[name] = formatMessage(message, lang, values);
    }
    return formatted;
  };
}

function readAnnotation(ctx: ResourceContext, name: string, record: TextRecord): ReadAnnotation {
  const shown = ctx.translations.translate(ctx.translations.fallback, record);
  const read = readMessage(shown.text);
  if (!read.ok) throw new Error(`the text is not a message: ${read.problems.map((problem) => problem.message).join("; ")}`);
  // Every branch is counted: formatting checks the names of each, whichever a count selects.
  const reads = new Map<string, number>();
  const reading = (placeholder: string) => reads.set(placeholder, (reads.get(placeholder) ?? 0) + 1);
  let parts = 0;
  let characters = 0;
  const pending: Message[] = [read.message];
  while (pending.length > 0) {
    const at = pending.pop()!;
    if (isPattern(at)) {
      parts += at.length;
      for (const part of at) {
        if (typeof part === "string") characters += part.length;
        else reading(part.placeholder);
      }
      continue;
    }
    reading(at.plural);
    for (const branch of Object.values(at.cases)) {
      parts++;
      pending.push(branch);
    }
  }
  return { name, message: read.message, lang: shown.lang, cost: ANNOTATION_COST + parts + Math.ceil(characters / CHARACTERS_WRITTEN), reads };
}

function sampleValues(sample: Sample): Record<string, MessageValue> {
  const values: Record<string, MessageValue> = {};
  for (const [name, value] of Object.entries(textValuesFromSources(["sample/labels", "sample/value"], { sample }))) {
    values[name] = typeof value === "number" || typeof value === "bigint" ? value : String(value);
  }
  return values;
}

function writtenLength(text: MessageSource): number {
  if (typeof text === "string") return text.length;
  return Object.values(text.cases).reduce((length, branch) => length + 1 + writtenLength(branch), text.plural.length);
}

/** Writing `value` once. */
function valueCost(value: MessageValue): number {
  if (typeof value === "string") return Math.floor(value.length / CHARACTERS_WRITTEN);
  if (typeof value === "bigint") return NUMBER_COST + value.toString().length;
  const size = Math.abs(value);
  return NUMBER_COST + (Number.isFinite(size) && size >= 1 ? 1 + Math.floor(Math.log10(size)) : 0);
}
