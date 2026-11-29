import type { DocumentRef, ExpressionLocation } from "./scope.js";

/** How long the locations resource may take before a failure is logged without one. */
export const LOCATIONS_WAIT_MS = 5000;

interface DocumentState {
  /** `expression` and message of every failure already logged for the document. */
  seen: Set<string>;
  /** Asked once, on the document's first failure. */
  locations?: Promise<ExpressionLocation[] | undefined>;
}

const documents = new WeakMap<DocumentRef, DocumentState>();
/** Failures that arose outside any held document. */
const unattributed: DocumentState = { seen: new Set() };
const pending = new Set<Promise<void>>();

/** What one logged failure says: the expression, why it failed and every place it is written. */
export function describeFailure(expression: string, message: string, locations: ExpressionLocation[] | undefined): string {
  const head = `[telo ui] The expression ${JSON.stringify(expression)} failed: ${message}`;
  if (locations === undefined) return `${head}\n  Where it is written is unavailable: the document's locations could not be read.`;
  const at = locations.filter((entry) => entry.expression === expression);
  if (at.length === 0) return `${head}\n  Where it is written is unavailable: the document names no location for it.`;
  return `${head}\n${at.map(({ location }) => `  written at ${location.module} ${location.file}:${location.line}:${location.column}`).join("\n")}`;
}

function askLocations(document: DocumentRef): Promise<ExpressionLocation[] | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), LOCATIONS_WAIT_MS);
    const settle = (answer: ExpressionLocation[] | undefined) => {
      clearTimeout(timer);
      resolve(answer);
    };
    document.locate().then(settle, () => settle(undefined));
  });
}

/**
 * Logs a failure to the console once per document, distinct expression and
 * message, with every location the document's locations resource names for
 * the expression. A document is asked for its locations once, on its first
 * failure; with no answer the failure is logged without one and says so.
 */
export function reportFailure(document: DocumentRef | undefined, expression: string, message: string): void {
  const state = document === undefined ? unattributed : (documents.get(document) ?? (documents.set(document, { seen: new Set() }), documents.get(document)!));
  const key = JSON.stringify([expression, message]);
  if (state.seen.has(key)) return;
  state.seen.add(key);
  if (document !== undefined) state.locations ??= askLocations(document);
  const logged = (state.locations ?? Promise.resolve(undefined)).then((locations) => {
    console.error(describeFailure(expression, message, locations));
  });
  const tracked = logged.finally(() => pending.delete(tracked));
  pending.add(tracked);
}

/** Resolves once every failure reported so far has been logged. */
export async function failuresLogged(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}
