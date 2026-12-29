import type { FieldType, FieldValue } from "@telorun/semantic-layer";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?([Zz]|[+-]\d{2}:\d{2})$/;
const DAY_MS = 86_400_000;

const NAMES: Record<FieldType, string> = {
  text: "text",
  integer: "a whole number",
  number: "a number",
  boolean: "true or false",
  date: "a date",
  instant: "a date and time with its offset",
};

/** An instant's day, in UTC, as a dimension typed `date` holds it. */
export const dayOf = (instant: number): number => Math.floor(instant / DAY_MS) * DAY_MS;

/**
 * A label's text as a dimension of a type holds it; a label with no text is missing. Text that is
 * no such value fails the question, so that no record leaves a total silently.
 */
export function labelValue(text: string | undefined, type: FieldType, where: string): FieldValue {
  if (!text) return null;
  switch (type) {
    case "text":
      return text;
    case "boolean":
      if (text === "true" || text === "false") return text === "true";
      break;
    case "integer":
      if (/^[+-]?\d+$/.test(text)) return Number.isSafeInteger(Number(text)) ? Number(text) : BigInt(text);
      break;
    case "number":
      if (Number.isFinite(Number(text))) return Number(text);
      break;
    default: {
      if (DATE.test(text) || INSTANT.test(text)) {
        const millis = Date.parse(text);
        if (!Number.isNaN(millis)) return type === "date" ? dayOf(millis) : millis;
      }
    }
  }
  throw new Error(`${where} holds '${text.slice(0, 64)}', which is not ${NAMES[type]}.`);
}
