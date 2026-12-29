import { RuntimeError, type PreparedDeclarationDiagnostic, type ResourceContext } from "@telorun/sdk";
import { DASHBOARD_LIMITS, limitExceeded } from "./dashboard-limits.js";
import { dashboardInvalid, type Issue } from "./dashboard-refusals.js";
import { isMapping, type DocumentValue } from "./document-text.js";

/** The runtime's reading of a stored text, which is the one it judges. */
export type DeclarationReader = Pick<ResourceContext, "readDeclaration">;

/** A document within its bounds, read once for everything that judges it. */
export interface MeasuredDocument {
  readonly text: string;
  readonly value: DocumentValue;
}

/** A text that holds no document, and why. */
export interface UnreadableText {
  readonly refused: readonly Issue[];
}

/** A document that may be judged under a name, or `""` where it has none yet, refused before anything is asked about it. */
export function acceptedDocument(text: string, dashboard: string, reader: DeclarationReader): MeasuredDocument {
  const document = measuredDocument(text, reader);
  if ("refused" in document) throw dashboardInvalid(dashboard, document.refused);
  return document;
}

/** Reads a document as the runtime does and counts what a dashboard may hold of its own; it throws where either is too much. */
export function measuredDocument(text: string, reader: DeclarationReader): MeasuredDocument | UnreadableText {
  if (typeof reader.readDeclaration !== "function") {
    throw new RuntimeError("ERR_CONTROLLER_HOST_INCOMPATIBLE", "This runtime cannot read a dashboard saved while it runs; use a telo that offers ctx.readDeclaration.");
  }
  const { diagnostics, document: value } = reader.readDeclaration(text);
  if (!value) {
    for (const { data } of diagnostics) if (data) throw pastTheRuntimes(data);
    return { refused: errorsOf(diagnostics) };
  }
  countPanels(value);
  countParts(value);
  countQueries(value);
  return { text, value };
}

/** What the runtime refuses of a text, as findings about it. */
export const errorsOf = (diagnostics: readonly PreparedDeclarationDiagnostic[]): Issue[] =>
  diagnostics
    .filter(({ severity }) => severity === "error")
    .map(({ pointer, code, rule, message }) => ({ pointer: pointer ?? "", code, ...(rule !== undefined && { rule }), message }));

/** A bound the runtime has for any text, as a dashboard past it is told. */
function pastTheRuntimes({ limit, maximum, actual }: NonNullable<PreparedDeclarationDiagnostic["data"]>) {
  const most = limit === "bytes" ? `${maximum / 1024} KiB` : `${maximum.toLocaleString("en-US")} ${limit}`;
  // Of a text too long to be read, its own length; of what it holds, an alias counts at each place.
  const past = actual === undefined ? `The dashboard holds more than ${most}, an alias counted at each place it stands.` : `The dashboard's document is larger than ${most}.`;
  return limitExceeded(limit as "bytes" | "values" | "expressions", maximum, `${past} Split it into several.`, actual);
}

/** What a dashboard past each bound of its own is told. */
const PAST = {
  panels: "has more than 200 panels",
  parts: "has more than 1,000 parts",
  queries: "asks its datasets more than 300 questions",
} as const;

/** Counts something of a document, refusing the first one past what is allowed. */
function counter(limit: keyof typeof PAST): (more?: number) => void {
  const maximum = DASHBOARD_LIMITS[limit];
  let counted = 0;
  return (more = 1) => {
    counted += more;
    if (counted > maximum) throw limitExceeded(limit, maximum, `The dashboard ${PAST[limit]}. Split it into several.`);
  };
}

/** Panels where a document holds them; an alias counts at each place it stands. */
function countPanels(dashboard: DocumentValue): void {
  const count = counter("panels");
  const visitCells = (cells: unknown): void => {
    if (Array.isArray(cells)) for (const cell of cells) if (isMapping(cell)) visit(cell.panel);
  };
  const visit = (panel: unknown): void => {
    if (!isMapping(panel)) return;
    count();
    visitCells(panel.cells);
    if (Array.isArray(panel.tabs)) for (const tab of panel.tabs) if (isMapping(tab)) visitCells(tab.cells);
    visit(panel.panel);
  };
  visitCells(dashboard.cells);
}

function countParts(document: DocumentValue): void {
  const count = counter("parts");
  eachPart(document, () => count());
}

/** What asks a dataset: a chart panel with its overlays, a repeat, and a control offering a dimension's values. */
function countQueries(document: DocumentValue): void {
  const count = counter("queries");
  eachPart(document, ({ kind, overlays }) => {
    const name = String(kind).replace(/^(?:Dashboards|Self)\./, "");
    if (name === "ChartPanel") count(1 + (Array.isArray(overlays) ? overlays.length : 0));
    else if (name === "RepeatPanel" || name === "ChoiceControl") count();
  });
}

/** Everything a document writes with a `kind`. */
function eachPart(value: unknown, visit: (part: DocumentValue) => void): void {
  if (Array.isArray(value)) for (const item of value) eachPart(item, visit);
  if (!isMapping(value)) return;
  if (typeof value.kind === "string") visit(value);
  for (const member of Object.values(value)) eachPart(member, visit);
}
