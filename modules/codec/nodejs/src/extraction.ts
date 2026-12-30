/**
 * The contract of a `Codec.Extraction` instance: typed fields read from one
 * document's bytes. Normative text: `docs/extraction-contract.md`.
 */
import type { InvokeContext, UrlValue } from "@telorun/sdk";

/** What a `Codec.Extraction` instance implements. Recognised by these three methods, never by its class. */
export interface Extraction {
  /** Lower-case media types read by default: exact, or a range such as `application/*+json`. */
  mediaTypes(): readonly string[];
  /** The evaluated settings, as manifest data: everything beside the document that decides which values are read. */
  settings(): Readonly<Record<string, unknown>>;
  /** Reads one document. Anything that is not an outcome is thrown as raised. */
  extract(document: ExtractionDocument, ctx?: InvokeContext): Promise<ExtractionOutcome>;
}

export interface ExtractionDocument {
  readonly content: Uint8Array;
  /** The charset declared for the content, or null. */
  readonly charset: string | null;
  /** What relative addresses resolve against, or null. */
  readonly baseUrl: UrlValue | null;
}

export type ExtractionOutcome =
  | { readonly outcome: "extracted"; readonly fields: Readonly<Record<string, unknown>> }
  | { readonly outcome: "malformed"; readonly message: string }
  | { readonly outcome: "fieldFailed"; readonly field: string; readonly selector: string; readonly message: string };

export function isExtraction(value: unknown): value is Extraction {
  if (value === null || typeof value !== "object") return false;
  const { mediaTypes, settings, extract } = value as Partial<Record<keyof Extraction, unknown>>;
  return typeof mediaTypes === "function" && typeof settings === "function" && typeof extract === "function";
}
