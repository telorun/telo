import type { UrlValue } from "@telorun/sdk";
import catalog from "../../operations.json" with { type: "json" };

/** A duration as the value domain holds it (`celDurationFromNanos`). */
export type DurationValue = NonNullable<unknown>;

/** An integer input: a CEL int64 crosses as a bigint, a JSON one as a number. */
export type Integer = number | bigint;

/** What every state-changing operation answers: the tab it left selected or acted
 *  on, at its address. A host answers `url` as text; the kinds build the `Telo.Url`. */
export interface TabState {
  tab: string;
  url: string;
  title: string;
}

/** One tab of a session, `Playwright.Tab`. */
export interface TabEntry extends TabState {
  selected: boolean;
}

export interface UploadedFile {
  name: string;
  mediaType: string;
  content: Uint8Array;
}

export interface FormField {
  target: string;
  element?: string;
  name: string;
  type: "textbox" | "checkbox" | "radio" | "combobox" | "slider";
  value: string;
}

export type ConsoleLevel = "error" | "warning" | "info" | "debug";

export interface ConsoleMessage {
  level: ConsoleLevel;
  text: string;
  url: string | null;
  line: number | null;
}

export interface NetworkRequestEntry {
  /** 1-based ordinal of the request in its tab. */
  index: number;
  method: string;
  url: string;
  resourceType: string;
  status: number | null;
  failure: string | null;
}

export type NetworkRequestPart = "request-headers" | "request-body" | "response-headers" | "response-body";

export interface MainResponse {
  /** The address it came from, after every redirect. */
  url: string;
  status: number;
  /** Names in lower case. */
  headers: Record<string, string>;
}

/** Taken by every operation of an open session. */
interface TabInputs {
  tab?: string;
  timeout?: DurationValue;
}

interface TargetInputs extends TabInputs {
  target: string;
  element?: string;
}

interface Bounded {
  maxBytes?: Integer;
}

interface Page {
  cursor?: string;
  limit?: Integer;
}

interface Contract<Inputs, Output> {
  inputs: Inputs;
  output: Output;
}

/** Inputs (everything but `session` and `replay`) and answer per operation. */
export interface OperationContracts {
  navigate: Contract<TabInputs & { url: UrlValue | string }, TabState>;
  "navigate-back": Contract<TabInputs, TabState>;
  click: Contract<
    TargetInputs & {
      doubleClick?: boolean;
      button?: "left" | "right" | "middle";
      modifiers?: Array<"Alt" | "Control" | "ControlOrMeta" | "Meta" | "Shift">;
    },
    TabState
  >;
  hover: Contract<TargetInputs, TabState>;
  drag: Contract<
    TabInputs & { startTarget: string; startElement?: string; endTarget: string; endElement?: string },
    TabState
  >;
  drop: Contract<TargetInputs & { files?: UploadedFile[]; data?: Record<string, string> }, TabState>;
  "type-text": Contract<TargetInputs & { text: string; submit?: boolean; slowly?: boolean }, TabState>;
  "press-key": Contract<TabInputs & { key: string }, TabState>;
  "fill-form": Contract<TabInputs & { fields: FormField[] }, TabState>;
  "select-option": Contract<TargetInputs & { values: string[] }, TabState>;
  "upload-files": Contract<TabInputs & { target?: string; element?: string; files?: UploadedFile[] }, TabState>;
  "handle-dialog": Contract<TabInputs & { accept: boolean; promptText?: string }, TabState>;
  "resize-viewport": Contract<TabInputs & { width: Integer; height: Integer }, TabState>;
  "emulate-media": Contract<
    TabInputs & {
      colorScheme?: "light" | "dark" | null;
      reducedMotion?: "reduce" | "no-preference" | null;
      forcedColors?: "active" | "none" | null;
      contrast?: "more" | "no-preference" | null;
      media?: "screen" | "print" | null;
    },
    TabState
  >;
  evaluate: Contract<
    TabInputs & Bounded & { function: string; target?: string; element?: string },
    TabState & { value: unknown }
  >;
  "run-code": Contract<TabInputs & Bounded & { code: string }, TabState & { value: unknown }>;
  "wait-for": Contract<TabInputs & { time?: number; text?: string; textGone?: string }, TabState>;
  "open-tab": Contract<{ timeout?: DurationValue; url?: UrlValue | string }, TabState>;
  "close-tab": Contract<TabInputs, TabState>;
  "select-tab": Contract<{ tab: string; timeout?: DurationValue }, TabState>;
  "list-tabs": Contract<{ timeout?: DurationValue }, { tabs: TabEntry[] }>;
  "get-content": Contract<TabInputs & Bounded, TabState & { html: string; response: MainResponse | null }>;
  "take-snapshot": Contract<
    TabInputs & Bounded & { target?: string; depth?: Integer; boxes?: boolean },
    TabState & { snapshot: string }
  >;
  "find-elements": Contract<
    TabInputs & { text?: string; regex?: string; maxResults?: Integer },
    TabState & { total: number; snapshot: string }
  >;
  "take-screenshot": Contract<
    TabInputs & {
      target?: string;
      element?: string;
      type?: "png" | "jpeg" | "webp";
      fullPage?: boolean;
      scale?: "css" | "device";
      omitBackground?: boolean;
    },
    { content: Uint8Array; mediaType: string }
  >;
  "list-console-messages": Contract<
    TabInputs & Page & { level?: ConsoleLevel; all?: boolean },
    { messages: ConsoleMessage[]; next: string | null }
  >;
  "list-network-requests": Contract<
    TabInputs & Page & { static?: boolean; filter?: string; all?: boolean },
    { requests: NetworkRequestEntry[]; next: string | null }
  >;
  "get-network-request": Contract<
    TabInputs & Bounded & { index: Integer; part?: NetworkRequestPart },
    NetworkRequestEntry & {
      duration: DurationValue | null;
      requestHeaders: Record<string, string> | null;
      responseHeaders: Record<string, string> | null;
      requestBody: Uint8Array | null;
      responseBody: Uint8Array | null;
    }
  >;
}

export type OperationName = keyof OperationContracts;
export type OperationInputs<O extends OperationName> = OperationContracts[O]["inputs"];
export type OperationOutput<O extends OperationName> = OperationContracts[O]["output"];

export interface OperationEntry {
  /** The wire name, used in `perform`, in a path and in error data. */
  operation: OperationName;
  kind: string;
  /** Recorded before it acts, takes `replay`, and is sent once by a remote host. */
  journaled: boolean;
}

/** Every operation of an open session, `operations.json`. */
export const OPERATIONS: readonly OperationEntry[] = catalog as OperationEntry[];

const byName = new Map(OPERATIONS.map((entry) => [entry.operation, entry]));

/** The entry of a wire name; undefined for a name that is no operation. */
export function operationEntry(name: string): OperationEntry | undefined {
  return byName.get(name as OperationName);
}

/** `limit` when a listing names none, and the most one page holds. */
export const DEFAULT_PAGE_LIMIT = 100;
/** `maxBytes` when an operation names none. */
export const DEFAULT_MAX_BYTES = 10_485_760;
