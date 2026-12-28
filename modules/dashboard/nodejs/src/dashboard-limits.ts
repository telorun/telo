import { InvokeError } from "@telorun/sdk";

/** What one dashboard may ask of a server, wherever it is drawn, beside what the runtime allows any stored document. None is a setting. */
export const DASHBOARD_LIMITS = {
  /** Written in a document, at every depth, a repeat's once. */
  panels: 200,
  /** Everything a document writes with a `kind`. */
  parts: 1_000,
  /** What a document asks its datasets: a chart's own and each overlay's, a repeat's values, a control's choices. */
  queries: 300,
  /** Drawn in one answer, a repeat's once for each value. */
  drawnPanels: 500,
  /** Of one panel with its overlays, and of all the panels an answer holds the rows of. */
  rows: 100_000,
  /** What the panels of one answer write as UTF-8: their texts and charts, their rows and pictures aside. */
  answerBytes: 4_194_304,
  /** The units the texts and queries of one panel spend together, and those of every panel of an answer. */
  panelEvaluation: 1_000_000,
  answerEvaluation: 10_000_000,
} as const;

const CODE = "ERR_DASHBOARD_LIMIT_EXCEEDED";

type Limit = "bytes" | "values" | "expressions" | "panels" | "parts" | "queries" | "rows" | "evaluation";

export function limitExceeded(limit: Limit, maximum: number, message: string, actual?: number): InvokeError {
  return new InvokeError(CODE, message, { limit, maximum, ...(actual !== undefined && { actual }) });
}

export const isLimitExceeded = (error: unknown): error is InvokeError => error instanceof InvokeError && error.code === CODE;
