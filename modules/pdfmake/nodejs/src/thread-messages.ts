/** What passes between the application's thread and a thread drawing a PDF. */
import type { MessagePort } from "node:worker_threads";

export interface RendererData {
  /** The bundle the thread runs, so a second copy of it loaded there serves nothing. */
  readonly entry: string;
  /** Answers to a page's header or footer come on it, so the thread can wait for one. */
  readonly port: MessagePort;
  readonly signal: SharedArrayBuffer;
}

export type Fonts = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface DrawJob {
  /** The bundle that exports `name`; absent for a plain document, which this bundle draws. */
  readonly module?: string;
  readonly name?: string;
  readonly input: unknown;
  readonly owner: string;
  readonly fonts: Fonts;
  /** The font files this thread has not been sent yet. */
  readonly files: Readonly<Record<string, string>>;
  readonly header: boolean;
  readonly footer: boolean;
}

export type Furnishing = "header" | "footer";

export type ThreadReply =
  | { readonly type: "page"; readonly part: Furnishing; readonly page: number; readonly pageCount: number }
  | { readonly type: "done"; readonly result: unknown }
  | { readonly type: "failed"; readonly code?: string; readonly message: string };

export type PageReply = { readonly nodes: unknown } | { readonly failed: true };
