/**
 * What this bundle reaches only in the application's thread. A thread drawing a PDF has no kernel, so
 * `@telorun/sdk` and a module library that loads it throw when evaluated there: nothing else in this
 * bundle imports either but by type.
 */
import { workerData } from "node:worker_threads";
import type * as FontModule from "@telorun/font";
import type * as Sdk from "@telorun/sdk";

/** The member of `workerData` that marks a thread drawing PDFs. */
export const RENDERER_MARKER = "telo.pdfmake.renderer";

export const inRendererThread = (workerData as Record<string, unknown> | null | undefined)?.[RENDERER_MARKER] === true;

export const sdk = inRendererThread ? (undefined as unknown as typeof Sdk) : await import("@telorun/sdk");
export const font = inRendererThread ? (undefined as unknown as typeof FontModule) : await import("@telorun/font");

/** A failure with its code: the SDK's error in the application, a plain one in a thread, which the application raises as its own. */
export function refusal(code: string, message: string, cause?: unknown): Error {
  if (!inRendererThread) return new sdk.InvokeError(code, message, undefined, cause === undefined ? undefined : { cause });
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code });
}
