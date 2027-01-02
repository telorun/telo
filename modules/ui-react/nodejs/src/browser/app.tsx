import { Component, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ViewerContext, type Viewer } from "./current-location.js";
import { PageHostContext } from "./destination.js";
import { BUILT_IN, ControlsContext, loadControls, type ControlsField, type EffectiveControls } from "./effective-controls.js";
import { HostContext, NodeDrawingContext, HostStore } from "./host.js";
import { openInNewTab } from "./framed-links.js";
import { HOST_TOKEN_UNAVAILABLE, readEmbedding, type Embedding, type VisitorAddresses } from "./identity.js";
import { DrawnNodes } from "./placed-nodes.js";
import { anchorMove } from "./link-address.js";
import { matchPage } from "./page-route.js";
import { ErrorNode, Loading, Nodes, type SpecNode } from "./nodes.js";
import type { SurfaceSpec } from "./surface.js";
import { openedLocation, OpenedPageSurface, useOpenedPage, type SearchedDocument } from "./opened-page.js";
import { MutationRunner, MutationRunnerContext } from "./mutation-call.js";
import { FileDrops, FileDropsContext } from "./file-drops.js";
import { FormRecords, FormRecordsContext } from "./form-records.js";
import { fetchDocument, fetchNotFound, type NotFoundAnswer, type PageDocument } from "./page-documents.js";
import { LayoutFrames, type LayoutDocument } from "./layout.js";
import { documentAt, pageLocationsUrl } from "./document-locations.js";
import type { PageAddresses } from "./page-addresses.js";
import { queryRoot } from "./query-root.js";
import { documentRoots } from "./scope.js";
import { setLocale } from "./ambient-roots.js";
import { importModule, RendererContext, RootsContext, type RendererEnvironment } from "./renderer-context.js";
import { Confirmation } from "./surface.js";
import { errorSpec, type ErrorSpec } from "./ui-error.js";
import { DEFAULT_TOASTER, ToasterHost, type ToasterPlacement } from "./toaster-host.js";
import { readTimeZoneCookie, reportTimeZone } from "./time-zone-report.js";
import { onViewerReturn } from "./viewer-return.js";
import { formatOwn, formatText, NO_TEXTS, TextsContext, type Texts, type TranslatedText } from "./texts.js";

interface AppDocument {
  bundle: string;
  digest: string;
  title: TranslatedText;
  /** The language the documents are in: a catalog's, else the application's own. */
  lang?: string;
  /** The time zone the server resolved for the request: the one every time is drawn in unless it names its own. */
  timeZone: string;
  /** Every page the application serves, by its full address: what a move within it may reach,
   *  and the ids of the layouts it is drawn in, outermost first (none: drawn bare). */
  pages: { path: string; title?: TranslatedText; layouts: string[] }[];
  /** Where each page and router stands by its `<Module>.<name>`: what a link answered after the page is delivered names. */
  pageAddresses: PageAddresses;
  /** The keyed texts in the request's language, and the set the renderer's own are drawn from. */
  texts: Texts;
  stylesheets: string[];
  /** The mechanics stylesheet of each built-in control in use, and the theme's control sets. */
  controls: ControlsField;
  /** The viewport width below which every compact surface applies, a CSS length. */
  compactBelow: string;
  /** The dialog a cold-loaded opened page falls back on, resolved against the application's defaults. */
  fallbackSurface: SurfaceSpec;
  /** The step of a button outside every sized element (a surface's close button, a toast's action). */
  buttonSize: "xs" | "sm" | "md" | "lg" | "xl";
  /** Where the application's toaster sits; bottom and end when not given. */
  toaster?: ToasterPlacement;
  /** The application's visitor routes; absent when it declares none. */
  visitor?: VisitorAddresses;
}

export interface AppProps {
  /** Mount path with no trailing slash; empty at the root. */
  prefix: string;
  /** The digest of the renderer that is running. */
  bundle: string;
  /** What a renderer newer than this one calls for. */
  reload?: () => void;
  loadModule?: RendererEnvironment["loadModule"];
  /** What frames the page; the window's own surroundings when not given. */
  embedding?: Embedding;
  /** Where the page reports what its reader cannot fix — a refused message context, an unreadable image of a reply, a failed claim or renewal; the console when not given. */
  report?: (message: string) => void;
}

/** How long a stylesheet may hold the first drawing back before the page is
 *  drawn without it. */
const STYLESHEET_WAIT_MS = 5000;

/** When a stylesheet that failed is asked for again. A browser drops every
 *  request under way when its network changes. */
const STYLESHEET_RETRIES_MS = [100, 400, 1000];

/** When each stylesheet link this page added has loaded, or failed for good. */
const settling = new WeakMap<HTMLLinkElement, Promise<void>>();

/** Keep the page's stylesheet links equal to the list, in its order. Settles
 *  once every one of them has loaded, has failed, or has taken too long,
 *  those an earlier call added included. */
function applyStylesheets(urls: string[]): Promise<void> {
  const links = [...document.head.querySelectorAll<HTMLLinkElement>("link[data-telo-stylesheet]")];
  if (links.map((link) => link.getAttribute("href")).join("\n") === urls.join("\n")) return inTime(links.map((link) => settling.get(link)));
  for (const link of links) link.remove();
  return inTime(
    urls.map((url) => {
      const link = stylesheetLink(url);
      document.head.append(link);
      return settling.get(link);
    }),
  );
}

/** A link to a stylesheet; one that fails is replaced where it stands by the next try. */
function stylesheetLink(url: string, tried = 0): HTMLLinkElement {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  link.setAttribute("data-telo-stylesheet", "");
  const done = new Promise<void>((resolve) => {
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener(
      "error",
      () => {
        if (tried === STYLESHEET_RETRIES_MS.length) return resolve();
        setTimeout(() => {
          if (!link.isConnected) return resolve();
          const again = stylesheetLink(url, tried + 1);
          link.replaceWith(again);
          void settling.get(again)!.then(resolve);
        }, STYLESHEET_RETRIES_MS[tried]);
      },
      { once: true },
    );
  });
  settling.set(link, done);
  return link;
}

const inTime = (settled: (Promise<void> | undefined)[]): Promise<void> =>
  Promise.race([Promise.all(settled).then(() => {}), new Promise<void>((resolve) => setTimeout(resolve, STYLESHEET_WAIT_MS))]);

/** The last boundary: whatever no node's own boundary caught is shown as the
 *  error node, so the document is never left blank. */
class RootBoundary extends Component<{ children: ReactNode }, { error?: ErrorSpec }> {
  state: { error?: ErrorSpec } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error: errorSpec(error, "ERR_UI_NODE_INVALID") };
  }

  render() {
    return this.state.error ? <ErrorNode error={this.state.error} /> : this.props.children;
  }
}

const STREAM_RETRY_MS = 2000;

/** The application, inside the last boundary. */
export function App(props: AppProps) {
  return (
    <RootBoundary>
      <Application {...props} />
    </RootBoundary>
  );
}

/**
 * The application: its header and navigation around the current page. It
 * fetches the application document once and a page document per page, follows
 * the address bar, and re-fetches when the server says it may have changed.
 */
function Application({ prefix, bundle, reload = () => window.location.reload(), loadModule, embedding, report }: AppProps) {
  const store = useMemo(() => new HostStore(prefix, undefined, embedding ?? readEmbedding(), report && { report }), [prefix]);
  // The one window-drop of this application, listening only while a file field is drawn.
  const fileDrops = useMemo(() => new FileDrops(), []);
  const host = useSyncExternalStore(store.subscribe, store.snapshot);
  const asking = useSyncExternalStore(store.subscribe, store.asking);
  const [app, setApp] = useState<AppDocument>();
  const compact = useCompact(app?.compactBelow);
  const base = useEnvironment(loadModule, prefix, compact, app?.pages, app?.pageAddresses, app?.lang, app?.timeZone, app?.buttonSize);
  // `locale` is fixed for the life of the application document: what every site reading it sees while it is drawn.
  setLocale({ lang: app?.lang, timeZone: app?.timeZone });
  // The controls the application draws with, once its theme's sets are loaded.
  const [controls, setControls] = useState<EffectiveControls>();
  const [page, setPage] = useState<PageDocument>();
  const [failure, setFailure] = useState<ErrorSpec>();
  const [refreshes, setRefreshes] = useState(0);
  // The report the held documents were requested under: the cookie as it stood at boot, after the browser's own report.
  const [requestedUnder] = useState(() => ({ report: readTimeZoneCookie() }));
  // Nothing is drawn before the first stylesheets are in: an unstyled page is
  // worse than the shell's spinner, which shows while the root is empty.
  const [styled, setStyled] = useState(false);
  const held = useRef<{ app?: AppDocument; page?: PageDocument; layouts: Map<string, LayoutDocument> }>({ layouts: new Map() });
  const drawnLayouts = useRef<string[]>([]);
  const [layouts, setLayouts] = useState<ReadonlyMap<string, LayoutDocument>>(new Map());
  // What an undeclared path was answered with; `children` is absent when the server sent none.
  const [missing, setMissing] = useState<{ path: string } & NotFoundAnswer>();
  const path = host.location.path;
  // The page the address opens, and the variables it fills.
  const matched = useMemo(() => (app ? matchPage(app.pages.map((candidate) => candidate.path), path) : undefined), [app, path]);
  const declared = matched && app?.pages.find((candidate) => candidate.path === matched.path);
  const absent = !declared && missing?.path === path ? missing : undefined;
  // A page names its layouts; an undeclared path is drawn in the ones the 404 answer names.
  const layoutIds = app === undefined ? undefined : declared ? declared.layouts : absent?.layouts;
  const layoutKey = layoutIds?.join("\u0000");

  const accept = <T extends { bundle: string }>(document: T): T | undefined => {
    if (document.bundle === bundle) return document;
    // The server holds a newer renderer than the one running.
    reload();
    return undefined;
  };

  useEffect(() => {
    window.addEventListener("popstate", store.syncFromAddress);
    return () => window.removeEventListener("popstate", store.syncFromAddress);
  }, [store]);

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let connected = false;
    const open = () => {
      source = new EventSource(`${prefix}/_telo/ui/events`, { withCredentials: true });
      source.addEventListener("hello", (event) => {
        if (JSON.parse((event as MessageEvent).data).bundle !== bundle) return reload();
        // A second hello is a reconnect: what was fetched may be stale.
        if (connected) setRefreshes((count) => count + 1);
        connected = true;
      });
      // The browser gives up for good on an answer that is not a stream (a server
      // still closing answers 503): the stream is asked for again.
      source.addEventListener("error", () => {
        if (source?.readyState !== EventSource.CLOSED) return;
        retry = setTimeout(open, STREAM_RETRY_MS);
      });
    };
    open();
    return () => {
      clearTimeout(retry);
      source?.close();
    };
  }, [prefix, bundle]);

  // A `telo run --watch` generation changed: the page revalidates its documents in
  // place, so mounted state and unsaved input survive, and reloads only when `bundle` differs.
  useEffect(() => {
    const refresh = (event: Event) => {
      event.preventDefault();
      setRefreshes((count) => count + 1);
    };
    window.addEventListener("telo:live-reload", refresh);
    return () => window.removeEventListener("telo:live-reload", refresh);
  }, []);

  // When the report changed behind the page, every document it holds is revalidated once.
  useEffect(() => {
    const compare = () => {
      const now = readTimeZoneCookie();
      if (now === requestedUnder.report) return;
      requestedUnder.report = now;
      setRefreshes((count) => count + 1);
    };
    const stopRequests = store.onBeforeRequest(compare);
    const stopReturn = onViewerReturn(() => {
      reportTimeZone();
      compare();
    });
    return () => {
      stopRequests();
      stopReturn();
    };
  }, [store]);

  useEffect(() => {
    let current = true;
    fetchDocument(host, `${prefix}/_telo/ui/app`, held.current.app).then(
      (fetched) => {
        const accepted = accept(fetched);
        if (!current || !accepted) return;
        held.current.app = accepted;
        // Before anything it holds is drawn, so no request goes ahead of the claim.
        store.identity.configure(accepted.visitor);
        setApp(accepted);
      },
      (error) => current && setFailure(errorSpec(error, "ERR_UI_REQUEST_FAILED")),
    );
    return () => {
      current = false;
    };
  }, [prefix, refreshes]);

  // One document per declared page: a move to another value of its variables fetches none.
  useEffect(() => {
    if (!app) return;
    let current = true;
    if (!declared) {
      fetchNotFound(host, `${prefix}/_telo/ui/page?path=${encodeURIComponent(path)}`).then(
        (answer) => {
          if (!current) return;
          setMissing({ path, ...answer });
          setFailure(undefined);
        },
        (error) => current && setFailure(errorSpec(error, "ERR_UI_REQUEST_FAILED")),
      );
      return () => {
        current = false;
      };
    }
    const holding = held.current.page?.path === declared.path ? held.current.page : undefined;
    if (!holding) setPage(undefined);
    fetchDocument(host, `${prefix}/_telo/ui/page?path=${encodeURIComponent(path)}`, holding).then(
      (fetched) => {
        const accepted = accept(fetched);
        if (!current || !accepted) return;
        held.current.page = accepted;
        setPage(accepted);
        setFailure(undefined);
      },
      (error) => current && setFailure(errorSpec(error, "ERR_UI_REQUEST_FAILED")),
    );
    return () => {
      current = false;
    };
  }, [prefix, app !== undefined, declared?.path, declared ? undefined : path, refreshes]);

  // Every layout of the page is revalidated with each page document, and whenever the stream
  // reconnects: a 304 keeps it, a new digest redraws that layout alone in place.
  useEffect(() => {
    if (layoutIds === undefined) return;
    let current = true;
    for (const id of layoutIds) {
      const holding = held.current.layouts.get(id);
      fetchDocument(host, `${prefix}/_telo/ui/layout?id=${encodeURIComponent(id)}`, holding).then(
        (fetched) => {
          const accepted = accept(fetched);
          if (!current || !accepted) return;
          if (accepted === holding) return;
          held.current.layouts.set(id, accepted);
          setLayouts(new Map(held.current.layouts));
        },
        (error) => current && setFailure(errorSpec(error, "ERR_UI_REQUEST_FAILED")),
      );
    }
    return () => {
      current = false;
    };
  }, [prefix, layoutKey, declared?.path, declared ? undefined : path, refreshes]);

  const sets = JSON.stringify(app?.controls.sets ?? null);
  useEffect(() => {
    if (!app) return;
    let current = true;
    void loadControls(app.controls.sets, base.loadModule).then((loaded) => current && setControls(loaded));
    return () => {
      current = false;
    };
  }, [sets]);

  useEffect(() => {
    if (!app) return;
    let current = true;
    void applyStylesheets([...app.stylesheets, ...Object.values(app.controls.stylesheets)]).then(() => current && setStyled(true));
    const title = formatText(app.texts, app.title, {});
    document.title = declared?.title ? `${formatText(app.texts, declared.title, {})} · ${title}` : title;
    if (app.lang === undefined) document.documentElement.removeAttribute("lang");
    else document.documentElement.lang = app.lang;
    return () => {
      current = false;
    };
  }, [app, declared]);

  // Framed, a link this application does not serve opens in a new tab. On the
  // document, so it sees what no handler nearer the link took.
  useEffect(() => {
    if (!store.framed) return;
    const listen = (event: globalThis.MouseEvent) => openInNewTab(event, prefix, base.pages, (href) => store.leave(href));
    document.addEventListener("click", listen);
    return () => document.removeEventListener("click", listen);
  }, [store, prefix, base.pages]);

  /** A plain click on an anchor to a page this application declares moves the
   *  page without leaving it. Anything else is the browser's. */
  const followAnchor = (event: MouseEvent) => {
    const to = anchorMove(event, prefix, base.pages);
    if (to !== undefined) host.navigate(to);
  };

  const shown = declared !== undefined && page?.path === declared.path ? page : undefined;
  const paramsKey = JSON.stringify(matched?.params ?? {});
  // One document per held page document: its failures are logged once, against the locations of what was served.
  const pageDocument = useMemo(() => documentAt(host, pageLocationsUrl(prefix, path)), [shown ?? missing, prefix, path]);
  const pageRoots = useMemo(
    () => documentRoots(pageDocument, { query: queryRoot((shown ?? absent)?.query, host.location.search), params: matched?.params ?? {} }),
    [(shown ?? absent)?.query, host.location.search, paramsKey, pageDocument],
  );
  // Another value of a variable is another record: the page is drawn afresh.
  const drawing = `${declared?.path ?? ""}\u0000${paramsKey}`;
  // The page's runner: what a success does is the runner's, and its writes go in the application's order.
  const runner = useMemo(() => new MutationRunner(store.order), [path, store]);
  // The page's forms: the settled record each holds, which a query or listing naming it reads.
  const forms = useMemo(() => new FormRecords(), [drawing]);
  // A page is drawn once all its layouts are in, so no chrome flashes in from the outside.
  const arranged = layoutIds !== undefined && layoutIds.every((id) => layouts.has(id));
  // While they load, what the last page drew stays as far as the new one shares it: those layouts stay mounted, none is drawn from the outside.
  // An undeclared path awaiting its 404 answer keeps what is drawn.
  const ids = layoutIds ?? drawnLayouts.current;
  if (arranged) drawnLayouts.current = ids;
  const framed = arranged || layoutIds === undefined ? ids : ids.slice(0, sharedPrefix(ids, drawnLayouts.current));
  const frames = useMemo(() => framed.flatMap((id) => layouts.get(id) ?? []), [framed.join("\u0000"), layouts]);
  const state = failure ? "error" : !app ? "loading" : !declared ? (absent ? "empty" : "loading") : shown ? "idle" : "loading";
  // The last page delivered keeps its width while the next one loads; an undeclared path takes the 404 answer's.
  const width = declared ? (shown ?? held.current.page)?.width : absent?.width;
  // A page fills while one of its own nodes does.
  const fill = !failure && shown?.children.some((child: SpecNode) => child.fill === true) ? "true" : undefined;
  // What a page key's surface is looked for in, once the route's documents are in: the page's nodes, then its layout's regions.
  const layoutRoots = useMemo(() => documentRoots(undefined, { query: queryRoot(undefined, host.location.search), params: {} }), [host.location.search]);
  const routeNodes = !app || !arranged ? undefined : declared ? shown?.children : absent ? (absent.children ?? []) : undefined;
  const documents = useMemo<SearchedDocument[] | undefined>(
    () =>
      routeNodes === undefined
        ? undefined
        : [
            { nodes: routeNodes, roots: pageRoots },
            ...frames.flatMap((layout) => [layout.header, layout.aside, layout.footer].map((nodes) => ({ nodes, roots: layoutRoots }))),
          ],
    [routeNodes, frames, pageRoots, layoutRoots],
  );
  const untitled = app === undefined ? "" : formatText(app.texts, app.title, {});
  const pages = useOpenedPage({ store, location: host.location, documents, untitled, texts: app?.texts ?? NO_TEXTS });
  const opened = openedLocation(pages.opened);
  const viewer = useMemo<Viewer>(() => ({ location: host.location, ...(opened === undefined ? {} : { opened }) }), [host.location, opened?.path, opened?.search]);
  // A failure is drawn whatever the styles: it must never be a spinner forever.
  if (!failure && (!styled || !controls)) return null;
  const texts = app?.texts ?? NO_TEXTS;
  const say = (key: string, values?: Readonly<Record<string, string>>) => formatOwn(texts, key, values);
  return (
    <FileDropsContext.Provider value={fileDrops}>
    <TextsContext.Provider value={texts}>
    <ControlsContext.Provider value={controls ?? BUILT_IN}>
    <HostContext.Provider value={store}>
    <NodeDrawingContext.Provider value={DrawnNodes}>
      <RendererContext.Provider value={base}>
      <ViewerContext.Provider value={viewer}>
      <PageHostContext.Provider value={pages.outside}>
        <LayoutFrames layouts={frames} compact={compact} fill={fill} onClick={followAnchor}>
          <main data-telo-part="main" data-fill={fill}>
            <div data-telo-part="page" data-state={state} data-width={width} data-fill={fill}>
              {failure ? (
                <>
                  <ErrorNode error={failure} />
                  {/* Before the application's texts, so in English like the failure itself. */}
                  {!app && failure.code === HOST_TOKEN_UNAVAILABLE && (
                    <button
                      data-telo-part="retry"
                      type="button"
                      onClick={() => {
                        store.identity.retryLoad();
                        setFailure(undefined);
                        setRefreshes((count) => count + 1);
                      }}
                    >
                      Try again
                    </button>
                  )}
                </>
              ) : !app || !arranged ? (
                <Loading />
              ) : !declared ? (
                absent ? (
                  absent.children ? (
                    <RootsContext.Provider value={pageRoots}>
                      <Nodes nodes={absent.children} />
                    </RootsContext.Provider>
                  ) : (
                    <>
                      <h1 data-telo-part="text">{say("notFound")}</h1>
                      <p data-telo-part="text">{say("noPageAt", { path })}</p>
                    </>
                  )
                ) : (
                  <Loading />
                )
              ) : (
                shown ? (
                  <MutationRunnerContext.Provider key={drawing} value={runner}>
                    <FormRecordsContext.Provider value={forms}>
                      <RootsContext.Provider value={pageRoots}>
                        <Nodes nodes={shown.children} />
                      </RootsContext.Provider>
                    </FormRecordsContext.Provider>
                  </MutationRunnerContext.Provider>
                ) : (
                  <Loading />
                )
              )}
            </div>
          </main>
        </LayoutFrames>
        {pages.opened && app && (
          <OpenedPageSurface opened={pages.opened} fallback={app.fallbackSurface} pages={app.pages} inside={pages.inside} accept={accept} refreshes={refreshes} onClose={pages.close} closeOf={pages.closeOf} />
        )}
        {app && <ToasterHost placement={app.toaster ?? DEFAULT_TOASTER} runner={runner} />}
      </PageHostContext.Provider>
        {asking && (
          <Confirmation
            title={say("unsavedQuestion")}
            description={say("unsavedDetail")}
            confirm={say("discard")}
            cancel={say("keepEditing")}
            onConfirm={() => store.answer(true)}
            onClose={() => store.answer(false)}
          />
        )}
      </ViewerContext.Provider>
      </RendererContext.Provider>
    </NodeDrawingContext.Provider>
    </HostContext.Provider>
    </ControlsContext.Provider>
    </TextsContext.Provider>
    </FileDropsContext.Provider>
  );
}

/** How many layouts two lists share from the outermost in. */
function sharedPrefix(a: readonly string[], b: readonly string[]): number {
  let length = 0;
  while (length < a.length && a[length] === b[length]) length++;
  return length;
}

function useEnvironment(
  loadModule: AppProps["loadModule"],
  prefix: string,
  compact: boolean,
  declared: AppDocument["pages"] | undefined,
  pageAddresses: PageAddresses | undefined,
  lang: string | undefined,
  timeZone: string | undefined,
  buttonSize: RendererEnvironment["buttonSize"] | undefined,
): RendererEnvironment {
  return useMemo(
    () => ({
      prefix,
      loadModule: loadModule ?? importModule,
      compact,
      pages: (declared ?? []).map((page) => page.path),
      pageAddresses: pageAddresses ?? {},
      lang: lang ?? "und",
      timeZone,
      buttonSize: buttonSize ?? "md",
    }),
    [prefix, loadModule, compact, declared, pageAddresses, lang, timeZone, buttonSize],
  );
}

/** Whether the viewport is narrower than the application's breakpoint. */
function useCompact(below: string | undefined): boolean {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    if (below === undefined || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(`(width < ${below})`);
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [below]);
  return compact;
}

/** What a host mounting the renderer may give it. */
export interface MountOptions {
  /** How a browser module — a component library, a theme's controls — is
   *  loaded by URL; the platform's `import()` when not given. */
  loadModule?: RendererEnvironment["loadModule"];
}

/** Render the application into the shell's root element, which says where it
 *  is mounted and which renderer it was served with. */
export function mount(root: HTMLElement, options: MountOptions = {}): Root {
  const rendered = createRoot(root);
  // Before the first request, so every request after it carries the report.
  reportTimeZone();
  rendered.render(
    <App prefix={root.dataset.teloMount ?? ""} bundle={root.dataset.teloBundle ?? ""} loadModule={options.loadModule} />,
  );
  return rendered;
}
