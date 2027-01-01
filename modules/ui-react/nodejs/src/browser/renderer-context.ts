import { createContext } from "react";
import type { Size } from "../contract/ui-react-controls.js";
import type { Param } from "./collection.js";
import type { PageAddresses } from "./page-addresses.js";
import type { ReadAnswer } from "./query-reads.js";
import { UiError } from "./ui-error.js";
import type { JsonSchema } from "./validation.js";

/** What every node of one rendered application shares. */
export interface RendererEnvironment {
  /** Mount path with no trailing slash; empty at the root. */
  prefix: string;
  /** Load a browser module by URL. */
  loadModule: (url: string) => Promise<Record<string, unknown>>;
  /** Whether the viewport is below the application's breakpoint. */
  compact: boolean;
  /** The paths of the pages the application declares. */
  pages: string[];
  /** Where each page and router stands by the name an answer links it by. */
  pageAddresses: PageAddresses;
  /** The language the documents are in; `und` when they declare none. */
  lang: string;
  /** The zone the server delivered; the browser's own for a document that names none. */
  timeZone?: string;
  /** The step of a button outside every sized element: a surface's close button, a toast's button. */
  buttonSize: Size;
}

/** One function for the life of the page: what is kept per loader outlives a change of the environment. */
export const importModule: RendererEnvironment["loadModule"] = (url) => import(/* @vite-ignore */ url);

export const RendererContext = createContext<RendererEnvironment>({
  prefix: "",
  loadModule: importModule,
  compact: false,
  pages: [],
  pageAddresses: {},
  lang: "und",
  buttonSize: "md",
});

/** The values the roots of a data scope hold — `data`, `query`, `error`,
 *  `row`, `values` — by name, for the bindings drawn beneath. */
export const RootsContext = createContext<Readonly<Record<string, unknown>>>({});

/** Where a tab bar is drawn: the bottom edge of the application, whatever region its navbar stands in. */
export const BottomSlotContext = createContext<HTMLElement | null>(null);

/** What the layouts around a frame pin at its edges, in pixels: the sticky headers above it and the tab bars below it. */
export interface PinnedEdges {
  top: number;
  bottom: number;
}

export const PinnedEdgesContext = createContext<PinnedEdges>({ top: 0, bottom: 0 });

/** How a tab bar tells the frame whose bottom slot it stands in how tall it is; `undefined` when it leaves. */
export const TabBarReportContext = createContext<(bar: object, height: number | undefined) => void>(() => {});

/** Whether what is drawn here is shown. Hidden content keeps its state and
 *  starts no request until it is shown. */
export const VisibleContext = createContext(true);

/** Whether what is drawn here is near enough to the viewport to send its reads. Being far hides nothing. */
export const NearContext = createContext(true);

/** What frames the node drawn next as its direct content, so it draws no frame of its own: a flush split view or a card. */
export type Embedding = false | "split" | "card";

export const EmbeddedContext = createContext<Embedding>(false);


/** Which links drawn here lead from a record's own content, not from a relation's label, an action's answer or a form: `all` of a
 *  layout's content, or in a list's cell the `values` alone, a link node there being drawn as anywhere else. */
export const RecordLinkContext = createContext<"all" | "values" | undefined>(undefined);

const NO_FILTERS: Param[] = [];

/** Where a listing draws its toolbar when the folded filter bar holding it takes
 *  it into its own row: `null` until that place exists, `undefined` when the
 *  listing draws its own. */
export const ListingToolbarContext = createContext<HTMLElement | null | undefined>(undefined);

/** The filters every table inside a filter bar obeys. */
export const FilterContext = createContext<Param[]>(NO_FILTERS);

/** The URL an app-relative path is requested at: under the mount. Any other
 *  reference is requested as written. */
export function underMount(prefix: string, path: string): string {
  return path.startsWith("/") ? prefix + path : path;
}

const DIGEST = /^[0-9a-f]{64}$/;

/**
 * Where an asset is served: every file a node names is requested through here.
 * Refused unless a browser reads the address as the segments written under a
 * digest, since a fragment's answer may name a file no server has judged.
 */
export function assetUrl(environment: RendererEnvironment, { digest, name }: { digest: string; name: string }): string {
  const written = `/${digest}/${name}`;
  const read = new URL(written, "http://asset.invalid").pathname;
  if (!DIGEST.test(digest) || written.includes("//") || !read.startsWith(`/${digest}/`) || read.split("/").length !== written.split("/").length) {
    throw new UiError("ERR_UI_NODE_INVALID", `'${digest}/${name}' names no asset: a file is named by a SHA-256 digest of 64 lower-case hexadecimal digits and its path below it.`);
  }
  return `${environment.prefix}/_telo/ui/assets${written}`;
}

/** What a page opened in a surface gives the forms in it: closing the surface it is open in, and saying a form is being sent. Absent on a page of its own. */
export interface OpenedPageHandle {
  close(): void;
  busy(busy: boolean): void;
}

export const OpenedPageContext = createContext<OpenedPageHandle | null>(null);

/** The query drawn in, as its last answer was read. */
export interface DrawnQuery {
  /** Its resolved address: what a form starting from the answer starts again on. */
  address: string;
  /** The app-relative path read, its query left out; none for an address leaving the application. */
  path?: string;
  /** The model of what it answers. */
  schema: JsonSchema;
  /** The answer drawn. */
  answer: ReadAnswer;
  /** The newest answer at that address, drawn or not. */
  latest(): ReadAnswer;
}

export const DrawnQueryContext = createContext<DrawnQuery | undefined>(undefined);
