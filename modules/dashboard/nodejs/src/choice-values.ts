import { decodeTypedFrame, encodeTypedFrame } from "@telorun/sdk";
import type { DatasetQuestion } from "@telorun/semantic-layer";
import type { AppliedFilter } from "./dashboard-outline.js";
import { cursorInvalid } from "./dashboard-refusals.js";
import { plainValue } from "./plain-value.js";

export interface ChoiceRequest {
  /** Keeps the values holding this text, in either case. */
  readonly search?: string | null;
  /** How many at most, 20 without one. */
  readonly limit?: number | null;
  /** The `next` of the page before. */
  readonly cursor?: string | null;
}

export interface Choices {
  readonly choices: readonly { readonly value: unknown }[];
  /** The cursor of the next page, null on the last. */
  readonly next: string | null;
}

/** The values one control offers, before any search. */
interface ChoiceSource {
  readonly parameter: string;
  readonly dimension: string;
  readonly mostRows: number;
  ask(question: DatasetQuestion, filters: readonly AppliedFilter[]): Promise<readonly Record<string, unknown>[]>;
}

const DEFAULT_LIMIT = 20;
/** How many values one page of a search looks at, so it may hold fewer than its limit while more follow. */
const SEARCHED = 10_000;

/** A page of the values, ascending. A dataset compares text by its case, so a search is made here. */
export async function readChoices({ parameter, dimension, mostRows, ask }: ChoiceSource, { search, limit: asked, cursor }: ChoiceRequest): Promise<Choices> {
  const limit = asked ?? DEFAULT_LIMIT;
  const wanted = search ? search.toLowerCase() : undefined;
  // One past the page tells whether more follow; the one without a value comes last and is none.
  const size = Math.min(wanted === undefined ? limit + 1 : SEARCHED, mostRows);
  const after = cursor == null ? undefined : valueAfter(cursor, parameter);
  const rows = await ask({ dimensions: [dimension], limit: size }, after === undefined ? [] : [{ dimension, operator: "gt", value: after }]);
  const values = rows.map((row) => plainValue(row[dimension])).filter((value) => value !== null);
  const found = wanted === undefined ? values : values.filter((value) => String(value).toLowerCase().includes(wanted));
  const page = found.slice(0, limit);
  // Beyond the last shown, or where this page's search ended.
  const last = found.length > limit ? page.at(-1) : rows.length === size ? values.at(-1) : undefined;
  return { choices: page.map((value) => ({ value })), next: last === undefined ? null : cursorAfter(parameter, last) };
}

const cursorAfter = (parameter: string, value: unknown): string => Buffer.from(encodeTypedFrame([parameter, value]), "utf8").toString("base64url");

function valueAfter(cursor: string, parameter: string): unknown {
  let read: unknown;
  try {
    read = decodeTypedFrame(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    // Any text may arrive here; one that is no frame is no cursor.
    throw cursorInvalid();
  }
  const [of, value] = Array.isArray(read) && read.length === 2 ? (read as [unknown, unknown]) : [];
  if (of !== parameter || !["string", "number", "bigint", "boolean"].includes(typeof value)) throw cursorInvalid();
  return value;
}
