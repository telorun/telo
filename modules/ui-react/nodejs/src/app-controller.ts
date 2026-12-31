import type { RequestScope } from "@telorun/http-dispatch";
import {
  canonicalTypeSchemaId,
  formatMessage,
  type InvokeContext,
  readMessage,
  RuntimeError,
  timestampMillis,
  type Message,
  type ResourceContext,
  type RuntimeResource,
  type TextRecord,
} from "@telorun/sdk";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { basename } from "node:path";
import {
  addressedLinks,
  type LinkTarget,
  fallbackSurface,
  isPage,
  isRouter,
  nameHeld,
  resolvedDocument,
  resolvedSize,
  separateLocations,
  SpecTranslator,
  type ExpressionLocation,
  type AsideSpec,
  type PageInstance,
  type RouterInstance,
  type ApplicationDefaults,
  iconAsset,
  isIcon,
} from "@telorun/ui";
import abi from "./contract/abi.json" with { type: "json" };
import layoutsContract from "./contract/layouts.json" with { type: "json" };
import { AssetStore, entryAssets, sha256Hex, type AssetRef } from "./asset-store.js";
import { CONTROL_MECHANICS, mechanicsFileName } from "./browser/controls/mechanics.js";
import { SPACING_CSS } from "./browser/spacing.js";
import { matchPage } from "./browser/page-route.js";
import { HostedNodes, type SpecNode } from "./component-abi.js";
import { holdsCurrent, servedDocument, SPEC_VERSION } from "./documents.js";
import { EventStreams } from "./event-streams.js";
import { headerReads, unionReads, varyHeader, type HeaderReads } from "./header-reads.js";
import { launcherScript, type LauncherConfig } from "./launcher-script.js";
import { customProperties } from "./launcher-styles.js";
import { RouteTable, type RoutedPage } from "./route-table.js";
import { shellHtml } from "./shell.js";
import type { ProvidedTheme } from "./theme-controller.js";
import { tokensStylesheet, type ProvidedTokens } from "./tokens-stylesheet.js";

/** The response header carrying the server's instant (RFC 3339, milliseconds, `Z`). */
const CLOCK_HEADER = "telo-clock-now";

type TokensEntry = { tokens: unknown; when?: unknown };

/** Nothing served here: the bare problem of a 404, as the server answers one. */
function notFound(reply: FastifyReply) {
  return reply
    .code(404)
    .type("application/problem+json; charset=utf-8")
    .send(JSON.stringify({ type: "about:blank", title: "Not Found", status: 404 }));
}

export type AppResource = RuntimeResource & {
  title: TextRecord;
  theme: unknown;
  tokens?: unknown;
  stylesheets?: string[];
  compactBelow?: string;
  /** What every element leaving a presentation member out takes; the documented defaults where omitted. */
  defaults?: ApplicationDefaults | null;
  /** Where toasts sit; bottom and end where not written. */
  toaster?: { side?: "top" | "bottom"; align?: "start" | "center" | "end" } | null;
  /** The `Ui.Router` holding the pages the application serves. */
  router: unknown;
  /** The page drawn for an address no page serves, one a router holds. */
  notFound?: unknown;
  /** The sites besides the application's own allowed to frame it. */
  frameAncestors?: "*" | string[] | null;
  /** The application's visitor routes, app-relative. */
  visitor?: { issue: string; claim?: string | null } | null;
  /** A corner button for other sites, opening `page` in a window. */
  launcher?: { page: unknown; label: TextRecord; icon?: unknown } | null;
};

interface Providing<T> {
  provide(): Promise<T>;
}

const provides = <T>(candidate: unknown): candidate is Providing<T> =>
  typeof (candidate as Providing<T> | null)?.provide === "function";

/** What a component may leave to the page: the ABI's supplied specifiers. */
const SUPPLIED: string[] = abi.specifiers;
/** The renderer imports the root API too, so the import map carries it. */
const MAPPED = [...SUPPLIED, "react-dom/client"];
/** The renderer's entry. Internal: the shell loads it by URL. */
const RENDERER = "@telorun/ui-react-renderer";
const HOST = "@telorun/ui-react";

const IMMUTABLE = "public, max-age=31536000, immutable";

/** The running telo's CEL engine, which the page evaluates expressions with. */
const CEL = "@telorun/cel";
/** The generation of the engine's browser entry this renderer is written against. */
const CEL_ABI = "cel-1";

/** A document as one request produces it, before its locations are taken out. */
interface Produced {
  document: Record<string, unknown>;
  reads: HeaderReads;
}

/** A text as the browser receives it: the chosen Message, parsed, and the
 *  language it is written in. */
interface Translated {
  message: Message;
  lang: string;
}

/** The keyed texts as the browser receives them: per set, each key's message
 *  in one language, and the set the renderer's own texts are drawn from. */
interface KeyedTexts {
  own: string;
  sets: Record<string, Record<string, Translated>>;
}

/** What is the same for every request landing on one language: built once per
 *  negotiated tag, so there are at most as many as the application serves. */
interface InLanguage {
  translator: SpecTranslator<Translated>;
  shell: string;
  title: Translated;
  /** Each page's title in the language; none for a page without one. */
  pageTitles: (Translated | undefined)[];
  texts: KeyedTexts;
  /** The launcher's label in the language; none without a launcher. */
  launcherLabel?: string;
  /** Translates a text the application document carries. */
  translate(record: TextRecord): Translated;
}

/** Everything resolved once, when the application is mounted. */
interface Started {
  /** Mount prefix, with no trailing slash; empty at the root. */
  mount: string;
  store: AssetStore;
  bundle: string;
  rendererUrl: string;
  importMap: Record<string, string>;
  /** The headers the application document, each page and the not-found answer read. */
  vary: { app: HeaderReads; pages: HeaderReads[]; notFound: HeaderReads };
  /** By negotiated tag. */
  languages: Map<string, InLanguage>;
  /** The page drawn for an address no page serves, with the layouts it stands in; none where the built-in answer is drawn. */
  notFound?: RoutedPage;
  /** Components this renderer cannot host, replaced as they are delivered. */
  hosted: HostedNodes<InvokeContext>;
  /** The stylesheet of each of the application's token sets, by instance. */
  tokens: Map<unknown, string>;
  /** What the launcher script is served from; none without a launcher. */
  launcher?: Launcher;
  /** Stylesheets every request gets, before and after its token set's. */
  leading: string[];
  trailing: string[];
  /** What the application document says of the controls: each built-in's
   *  mechanics stylesheet by control, and the sets replacing built-ins. */
  controls: { stylesheets: Record<string, string>; sets: { module: string; exports: string[] }[] };
}

/** What every launcher script of the application holds, whatever the request. */
interface Launcher {
  /** The page the window shows, under the mount. */
  page: string;
  icon?: string;
  ancestors: LauncherConfig["ancestors"];
  /** The custom properties of the theme, of each token set and of the application's stylesheets. */
  theme: string;
  tokens: Map<unknown, string>;
  trailing: string;
}

/** A page's title as a document member: absent for a page that has none. */
const titled = (title: Translated | undefined) => (title === undefined ? {} : { title });

/** A mount path with one leading slash and no trailing one; `""` at the root. */
function mountPrefix(prefix: string): string {
  const trimmed = prefix.replace(/\/+$/, "");
  return trimmed === "" || trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export class UiReactApp {
  private readonly owner: string;
  private readonly streams: EventStreams;

  constructor(
    private readonly resource: AppResource,
    private readonly ctx: ResourceContext,
    /** Every page the application serves, found by asking each router once. */
    private readonly routes: RouteTable,
  ) {
    this.owner = `UiReact.App '${resource.metadata.name}'`;
    this.streams = new EventStreams(this.owner, ctx);
  }

  /** Mount contract. Everything lives in one encapsulated scope under the
   *  prefix, so the routes and the not-found handler that answers with the
   *  shell are this mount's alone; the scope loads before the server listens,
   *  which is when the application's composites, themes and files are resolved. */
  register(app: FastifyInstance, prefix = "", requestScope?: RequestScope<FastifyRequest>): void {
    const mount = mountPrefix(prefix);
    app.register(
      async (scope) => {
        const started = await this.start(mount);
        // A server stops by waiting for its connections, and an event stream
        // never ends on its own.
        scope.addHook("preClose", () => this.streams.closeAll());
        scope.get("/_telo/ui/app", (request, reply) => this.serveApp(started, requestScope, request, reply));
        scope.get("/_telo/ui/page", (request, reply) => this.servePage(started, requestScope, request, reply));
        scope.get("/_telo/ui/layout", (request, reply) => this.serveLayout(started, requestScope, request, reply));
        scope.get("/_telo/ui/page/locations", (request, reply) => this.servePageLocations(started, requestScope, request, reply));
        scope.get("/_telo/ui/layout/locations", (request, reply) => this.serveLayoutLocations(started, requestScope, request, reply));
        scope.get("/_telo/ui/events", async (request, reply) => {
          reply.hijack();
          try {
            await this.streams.start(reply.raw, started.bundle, requestScope?.forRequest(request).context);
          } catch (error) {
            // Said once: on the request's record, written as the socket closes, or where no
            // transport records the request, as a line of its own.
            if (requestScope) requestScope.forRequest(request).reject(error, { unclaimed: true });
            else {
              this.ctx.log.error("An event stream could not be started", {
                owner: this.owner,
                message: error instanceof Error ? error.message : String(error),
              });
            }
            // The reply is no longer the server's to answer: nothing else ends it.
            reply.raw.destroy();
          }
        });
        if (started.launcher) {
          scope.get("/_telo/ui/launcher.js", (request, reply) => this.serveLauncher(started, requestScope, request, reply));
        }
        scope.get("/_telo/ui/assets/:digest/*", (request, reply) => this.serveAsset(started, request, reply));
        scope.setNotFoundHandler((request, reply) => this.serveShell(started, mount, requestScope, request, reply));
      },
      { prefix: mount === "" ? "/" : mount },
    );
  }

  private async start(mount: string): Promise<Started> {
    const store = new AssetStore();
    const urlOf = (ref: AssetRef) => `${mount}/_telo/ui/assets/${ref.digest}/${ref.name}`;

    const modules: Record<string, AssetRef> = {};
    const stylesheets: Record<string, AssetRef[]> = {};
    let hostAbi: string | undefined;
    for (const specifier of [...MAPPED, RENDERER]) {
      const entry = await this.ctx.resolveControllerBrowserEntry(specifier);
      const { module, assets } = entryAssets(entry);
      for (const asset of assets) await store.hold(asset);
      modules[specifier] = module;
      stylesheets[specifier] = assets.filter((asset) => asset.mediaType === "text/css");
      if (specifier === HOST) hostAbi = entry.abi;
    }
    const engine = await this.ctx.resolveBuiltinBrowserEntry(CEL);
    if (engine.abi !== CEL_ABI) {
      throw new RuntimeError(
        "ERR_BROWSER_ENTRY_ABI_UNSUPPORTED",
        `${this.owner}: the browser entry '${CEL}' of this telo release is written against '${engine.abi ?? "no abi"}', and this renderer accepts '${CEL_ABI}'. Use a release of UiReact that accepts it.`,
      );
    }
    const { module: engineModule, assets: engineAssets } = entryAssets(engine);
    for (const asset of engineAssets) await store.hold(asset);
    modules[CEL] = engineModule;
    for (const asset of this.routes.assets) await store.hold(asset);
    for (const layout of this.routes.layouts.values()) {
      for (const asset of layout.snapshot().assets) await store.hold(asset);
    }
    const notFound = this.notFoundPage();
    const hosted = new HostedNodes<InvokeContext>(
      { abis: hostAbi === undefined ? [] : [hostAbi], layoutAbis: [layoutsContract.generation], specifiers: SUPPLIED },
      (error, _node, context) =>
        this.ctx.log.error(
          "A component cannot be hosted and is shown as an error",
          { code: error.code, message: error.message },
          { context },
        ),
    );

    const serveFont = (name: string, format: { mediaType: string }, bytes: Uint8Array) =>
      urlOf(store.addBytes(name, format.mediaType, Buffer.from(bytes)));
    // What the launcher takes its colours from: the same sheets, in the same order.
    const launched = { theme: "", tokens: new Map<unknown, string>(), trailing: "" };
    const tokensSheet = (tokens: ProvidedTokens, name: string, owner: string, collect: (css: string) => void) => {
      const css = tokensStylesheet(tokens, owner, serveFont);
      collect(customProperties(css));
      return urlOf(store.addBytes(name, "text/css", Buffer.from(css)));
    };
    /** A stylesheet placed in a layer: served as it is, and named in the
     *  document by a stylesheet importing it into the layer. */
    const layered = (layer: string, ref: AssetRef) =>
      urlOf(store.addBytes(ref.name, "text/css", Buffer.from(`@import url(${JSON.stringify(urlOf(ref))}) layer(${layer});\n`)));

    const theme = await this.ctx
      .resolveRef(this.resource.theme, provides<ProvidedTheme>, () => `'theme' of ${this.owner}`, "UiReact.Theme")
      .provide();
    // Each control set the theme lists: its module and chunks served, its own
    // stylesheet in the control layer, and the built-in it replaces left unserved.
    const sets: Started["controls"]["sets"] = [];
    const setSheets: string[] = [];
    const replaced = new Set<string>();
    for (const set of theme.controls) {
      const { module, assets } = entryAssets(set.files);
      for (const asset of assets) await store.hold(asset);
      sets.push({ module: urlOf(module), exports: set.implements });
      for (const sheet of assets.filter((asset) => asset.mediaType === "text/css")) setSheets.push(layered("telo.control", sheet));
      for (const control of set.implements) replaced.add(control);
    }
    const themeSheets: string[] = [];
    if (theme.tokens !== undefined) themeSheets.push(tokensSheet(theme.tokens, "theme-tokens.css", theme.owner, (css) => (launched.theme += css)));
    for (const file of theme.stylesheets) {
      const bytes = await store.bytesOf(file);
      launched.theme += customProperties(bytes.toString("utf8"));
      themeSheets.push(layered("telo.theme", store.addBytes(basename(file), "text/css", bytes)));
    }

    const tokens = new Map<unknown, string>();
    for (const instance of this.tokenEntries().map((entry) => entry.tokens)) {
      if (tokens.has(instance)) continue;
      const provided = await this.ctx
        .resolveRef(instance, provides<ProvidedTokens>, () => `'tokens' of ${this.owner}`, "Ui.DesignTokens")
        .provide();
      tokens.set(instance, tokensSheet(provided, "tokens.css", this.owner, (css) => launched.tokens.set(instance, css)));
    }

    const spacing = urlOf(store.addBytes("spacing.css", "text/css", Buffer.from(SPACING_CSS)));
    const leading = [...stylesheets[RENDERER].map(urlOf), spacing, ...setSheets, ...themeSheets];
    const trailing: string[] = [];
    for (const file of this.resource.stylesheets ?? []) {
      const bytes = await store.bytesOf(file);
      launched.trailing += customProperties(bytes.toString("utf8"));
      trailing.push(urlOf(store.addBytes(basename(file), "text/css", bytes)));
    }
    // Each built-in control's mechanics, served on its own and named per
    // control — except a control the theme's sets replace.
    const controlStylesheets: Record<string, string> = {};
    for (const [control, css] of Object.entries(CONTROL_MECHANICS)) {
      if (replaced.has(control)) continue;
      controlStylesheets[control] = urlOf(store.addBytes(mechanicsFileName(control), "text/css", Buffer.from(css as string)));
    }

    const launcher = await this.launcher(store, launched);

    const bundle = modules[RENDERER].digest;
    const importMap: Record<string, string> = {};
    for (const specifier of [...MAPPED, CEL]) importMap[specifier] = urlOf(modules[specifier]);
    Object.assign(importMap, store.sharedFileRemaps(urlOf));
    // The server varies by the language itself; these are the other headers read.
    const vary = {
      app: unionReads(
        headerReads(this.tokenEntries().map((entry) => entry.when)),
      ),
      pages: this.routes.pages.map(({ instance }) => unionReads(instance.headerReads())),
      notFound: unionReads(...(notFound === undefined ? [] : [notFound.instance.headerReads()])),
    };
    return {
      mount,
      store,
      bundle,
      rendererUrl: urlOf(modules[RENDERER]),
      importMap,
      vary,
      languages: new Map(),
      ...(notFound === undefined ? {} : { notFound }),
      hosted,
      tokens,
      ...(launcher === undefined ? {} : { launcher }),
      leading,
      trailing,
      controls: { stylesheets: controlStylesheets, sets },
    };
  }

  /** The launcher's page, glyph and sites, resolved once. */
  private async launcher(store: AssetStore, styles: Pick<Launcher, "theme" | "tokens" | "trailing">): Promise<Launcher | undefined> {
    const declared = this.resource.launcher;
    if (declared == null) return undefined;
    const instance = this.ctx.resolveRef(declared.page, isPage, () => `'launcher.page' of ${this.owner}`, "Ui.Page");
    const page = this.routes.routed(instance);
    if (page === undefined) {
      throw new RuntimeError(
        "ERR_UI_PAGE_UNROUTED",
        `${this.owner}: 'launcher.page' names a page no router of the application holds. Add the page to a router the application reaches.`,
      );
    }
    if (page.address.includes("{")) {
      throw new RuntimeError(
        "ERR_UI_LAUNCHER_PAGE_HAS_PARAMETERS",
        `${this.owner}: 'launcher.page' opens a page at '${page.address}', whose variables the launcher cannot fill. Name a page with a fixed path.`,
      );
    }
    let icon: string | undefined;
    if (declared.icon != null) {
      const where = `'launcher.icon' of ${this.owner}`;
      const file = await this.ctx.resolveRef(declared.icon, isIcon, () => where, "Ui.Icon").provide();
      const { asset } = await iconAsset(file, this.owner, "launcher.icon");
      // Carried in the script: a mask loaded from another origin needs CORS the files are not served with.
      icon = `data:${asset.mediaType};base64,${(await store.bytesOf(file.file)).toString("base64")}`;
    }
    const allowed = this.resource.frameAncestors ?? [];
    return {
      page: page.address,
      ...(icon === undefined ? {} : { icon }),
      ancestors: allowed === "*" ? "*" : allowed.map((origin) => new URL(origin).origin),
      ...styles,
    };
  }

  /** The script other sites load, in the request's language and token set. */
  private serveLauncher(started: Started, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest, reply: FastifyReply) {
    const launcher = started.launcher!;
    const tag = this.languageOf(request, requestScope);
    const language = this.inLanguage(started, tag);
    const chosen = this.chosenTokens(request, requestScope);
    const script = launcherScript({
      label: language.launcherLabel!,
      ...(tag === "und" ? {} : { lang: tag }),
      ancestors: launcher.ancestors,
      page: launcher.page,
      ...(launcher.icon === undefined ? {} : { icon: launcher.icon }),
      styles: launcher.theme + (chosen === undefined ? "" : launcher.tokens.get(chosen.tokens)) + launcher.trailing,
      compactBelow: this.resource.compactBelow ?? "40rem",
    });
    const digest = sha256Hex(script);
    this.addVary(reply, started.vary.app);
    reply.header("cache-control", "private, no-cache").header("etag", `"${digest}"`);
    if (holdsCurrent(request.headers["if-none-match"], digest)) return reply.code(304).send();
    return reply.type("text/javascript; charset=utf-8").send(script);
  }

  /** The `frame-ancestors` directive of the shell, the application's own origin always included. */
  private framing(): string {
    const allowed = this.resource.frameAncestors;
    return `frame-ancestors ${allowed === "*" ? "*" : ["'self'", ...(allowed ?? [])].join(" ")}`;
  }

  private chosenTokens(request: FastifyRequest, requestScope: RequestScope<FastifyRequest> | undefined): TokensEntry | undefined {
    const scope = { request: this.requestOf(request, requestScope) };
    return this.tokenEntries().find((entry) => entry.when === undefined || this.ctx.expandValue(entry.when, scope) === true);
  }

  private tokenEntries(): TokensEntry[] {
    const tokens = this.resource.tokens;
    if (tokens === undefined) return [];
    return Array.isArray(tokens) ? (tokens as TokensEntry[]) : [{ tokens }];
  }

  private requestOf(request: FastifyRequest, requestScope: RequestScope<FastifyRequest> | undefined): Record<string, unknown> {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      headers[name] = Array.isArray(value) ? value.join(", ") : (value ?? "");
    }
    // Not enumerable: reading the language or the zone is what makes the response vary by it.
    const view = Object.defineProperty({ headers, ip: request.ip }, "lang", {
      get: () => this.languageOf(request, requestScope),
      enumerable: false,
      configurable: true,
    });
    return Object.defineProperty(view, "timeZone", {
      get: () => this.timeZoneOf(request, requestScope),
      enumerable: false,
      configurable: true,
    });
  }

  /** The zone the server resolved for the request; reading it records that the response depends on it. */
  private timeZoneOf(request: FastifyRequest, requestScope: RequestScope<FastifyRequest> | undefined): string {
    return requestScope === undefined ? this.ctx.resolveTimeZone([]) : requestScope.forRequest(request).timeZone;
  }

  /** The language the server negotiated for the request; reading it records that the response depends on it. */
  private languageOf(request: FastifyRequest, requestScope: RequestScope<FastifyRequest> | undefined): string {
    return requestScope === undefined ? this.ctx.translations.fallback : requestScope.forRequest(request).lang;
  }

  /** What every request in one language shares, built once for it. */
  private inLanguage(started: Started, tag: string): InLanguage {
    const held = started.languages.get(tag);
    if (held) return held;
    const parsed = (record: TextRecord): Translated => {
      const read = readMessage(record.text);
      if (!read.ok) {
        throw new RuntimeError(
          "ERR_MESSAGE_SYNTAX_INVALID",
          `${this.owner}: a text it shows is no message: ${read.problems.map((problem) => problem.message).join("; ")}.`,
        );
      }
      return { message: read.message, lang: record.lang };
    };
    const translate = (record: TextRecord): Translated => parsed(this.ctx.translations.translate(tag, record));
    const translator = new SpecTranslator<Translated>(
      {
        root: this.ctx.lookupSchema(canonicalTypeSchemaId("Ui", "SpecNode")) as Record<string, any>,
        resolve: (id) => this.ctx.lookupSchema(id) as Record<string, any> | undefined,
      },
      translate,
    );
    const title = translate(this.resource.title);
    const made: InLanguage = {
      translator,
      title,
      pageTitles: this.routes.pages.map(({ reading }) => (reading.title === undefined ? undefined : translate(reading.title))),
      texts: this.keyedTexts(tag, parsed),
      shell: shellHtml({
        title: formatMessage(title.message, title.lang, {}),
        ...(tag === "und" ? {} : { lang: tag }),
        prefix: started.mount,
        bundle: started.bundle,
        rendererUrl: started.rendererUrl,
        importMap: started.importMap,
      }),
      translate,
    };
    if (this.resource.launcher != null) {
      const label = translate(this.resource.launcher.label);
      made.launcherLabel = formatMessage(label.message, label.lang, {});
    }
    started.languages.set(tag, made);
    return made;
  }

  /**
   * Every keyed set the App's kind names in `x-telo-text-keys`, layered, in
   * `tag`; the first it names is the one the renderer's own texts are drawn
   * from, so no set is named here or in the renderer.
   */
  private keyedTexts(tag: string, parsed: (record: TextRecord) => Translated): KeyedTexts {
    const keyed = this.ctx.translations.keyed();
    const [own] = Object.keys(keyed);
    if (own === undefined) {
      throw new RuntimeError(
        "ERR_TEXT_KEYS_INVALID",
        `${this.owner}: its kind names no keyed set in 'x-telo-text-keys', so the renderer has no texts of its own to draw. Name the set of the vocabulary it draws first.`,
      );
    }
    const sets: KeyedTexts["sets"] = {};
    for (const [set, byLanguage] of Object.entries(keyed)) {
      const messages = byLanguage[tag];
      if (messages === undefined) {
        throw new RuntimeError("ERR_FATAL", `${this.owner}: the keyed set '${set}' holds no messages in '${tag}', a language the application serves.`);
      }
      sets[set] = Object.fromEntries(Object.entries(messages).map(([key, record]) => [key, parsed(record)]));
    }
    return { own, sets };
  }

  private send(request: FastifyRequest, reply: FastifyReply, produced: Produced) {
    const { document, reads } = produced;
    // The line an expression was written on is not what the viewer sees: it is served apart.
    const served = servedDocument(separateLocations(document).spec);
    this.addVary(reply, reads);
    this.stampClock(reply);
    reply.header("cache-control", "private, no-cache").header("etag", `"${served.digest}"`);
    if (holdsCurrent(request.headers["if-none-match"], served.digest)) return reply.code(304).send();
    return reply.type("application/json; charset=utf-8").send(served.text);
  }

  /** The server's instant as the reply is sent, in a header only: it is no part of a body, a digest or a `Vary`, so the page can estimate its skew from any answer, a 304 and a 404 included. */
  private stampClock(reply: FastifyReply): FastifyReply {
    return reply.header(CLOCK_HEADER, new Date(timestampMillis(this.ctx.now())).toISOString());
  }

  /** Adds the headers an expression read to the `Vary` the server may already have set for the language. */
  private addVary(reply: FastifyReply, reads: HeaderReads): void {
    const own = varyHeader(reads);
    if (own === undefined) return;
    const held = reply.getHeader("vary");
    const existing = (Array.isArray(held) ? held.join(",") : String(held ?? "")).split(",").map((token) => token.trim()).filter(Boolean);
    const tokens = new Map<string, string>();
    for (const token of [...existing, ...own.split(", ")]) tokens.set(token.toLowerCase(), token);
    reply.header("vary", tokens.has("*") ? "*" : [...tokens.values()].join(", "));
  }

  private serveApp(started: Started, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest, reply: FastifyReply) {
    const chosen = this.chosenTokens(request, requestScope);
    const visitor = this.resource.visitor;
    const tokens = chosen === undefined ? [] : [started.tokens.get(chosen.tokens) as string];
    const tag = this.languageOf(request, requestScope);
    const language = this.inLanguage(started, tag);
    return this.send(request, reply, {
      reads: started.vary.app,
      document: {
        specVersion: SPEC_VERSION,
        bundle: started.bundle,
        title: language.title,
        ...(tag === "und" ? {} : { lang: tag }),
        timeZone: this.timeZoneOf(request, requestScope),
        pages: this.routes.pages.map(({ address, layouts }, index) => ({
          path: address,
          ...titled(language.pageTitles[index]),
          layouts,
        })),
        pageAddresses: this.routes.pageAddresses,
        texts: language.texts,
        stylesheets: [...started.leading, ...tokens, ...started.trailing],
        controls: started.controls,
        compactBelow: this.resource.compactBelow ?? "40rem",
        toaster: { side: this.resource.toaster?.side ?? "bottom", align: this.resource.toaster?.align ?? "end" },
        fallbackSurface: fallbackSurface(this.resource.defaults),
        buttonSize: resolvedSize(null, null, "button", this.resource.defaults),
        ...(visitor == null ? {} : { visitor: { issue: visitor.issue, ...(visitor.claim == null ? {} : { claim: visitor.claim }) } }),
      },
    });
  }

  /** The chrome of one layout for this request. It holds the answers of the panes it handed the request to, so it varies by all of it. */
  private async produceLayout(started: Started, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest): Promise<Produced | undefined> {
    const id = (request.query as Record<string, unknown>).id;
    const layout = typeof id === "string" ? this.routes.layouts.get(id) : undefined;
    if (!layout) return undefined;
    const scope = { request: this.requestOf(request, requestScope) };
    const context = requestScope?.forRequest(request).context;
    const delivered = await layout.invoke(
      { request: scope.request as { headers: Record<string, string>; ip?: string }, defaults: this.resource.defaults },
      context,
    );
    const language = this.inLanguage(started, this.languageOf(request, requestScope));
    return {
      reads: "*",
      document: {
        specVersion: SPEC_VERSION,
        bundle: started.bundle,
        id,
        width: delivered.width,
        header: this.shown(started, this.linked(delivered.header, context), language, context),
        ...(delivered.aside === undefined ? {} : { aside: this.shownAside(started, this.resolved(this.linked(delivered.aside, context), "/$defs/Aside"), language, context) }),
        footer: this.shown(started, this.linked(delivered.footer, context), language, context),
      },
    };
  }

  private async serveLayout(started: Started, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest, reply: FastifyReply) {
    const produced = await this.produceLayout(started, requestScope, request);
    if (!produced) return notFound(this.stampClock(reply).header("cache-control", "private, no-cache"));
    return this.send(request, reply, produced);
  }

  /** Where each expression of the layout document for this request is written. */
  private async serveLayoutLocations(started: Started, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest, reply: FastifyReply) {
    const produced = await this.produceLayout(started, requestScope, request);
    if (!produced) return notFound(reply.header("cache-control", "private, no-store"));
    return this.sendLocations(reply, produced.reads, separateLocations(produced.document).locations);
  }

  private sendLocations(reply: FastifyReply, reads: HeaderReads, locations: ExpressionLocation[]) {
    this.addVary(reply, reads);
    return reply
      .header("cache-control", "private, no-store")
      .type("application/json; charset=utf-8")
      .send(JSON.stringify({ locations }));
  }

  /** An aside with its frame's texts, its actions and its content translated. */
  private shownAside(started: Started, aside: AsideSpec, language: InLanguage, context: InvokeContext | undefined): AsideSpec {
    const nothing = { type: "stack", children: [], fill: false };
    const framed = language.translator.node({ type: "split", aside: { ...aside, actions: [], content: nothing }, content: nothing, fill: false }) as {
      aside: AsideSpec;
    };
    return {
      ...framed.aside,
      actions: this.shown(started, aside.actions, language, context),
      content: this.shown(started, [aside.content], language, context)[0]!,
    };
  }

  /** The document of the page an address opens for this request; none when no page opens it.
   *  `requestScope` is the one of the server this request reached: one App may be mounted on several. */
  private async producePage(started: Started, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest): Promise<Produced | undefined> {
    const path = (request.query as Record<string, unknown>).path;
    const index = typeof path === "string" ? this.pageAt(path) : -1;
    const page = this.routes.pages[index];
    if (!page) return undefined;
    const scope = { request: this.requestOf(request, requestScope) };
    const context = requestScope?.forRequest(request).context;
    const delivered = await page.instance.invoke(
      { request: scope.request as { headers: Record<string, string>; ip?: string }, defaults: this.resource.defaults },
      context,
    );
    const tag = this.languageOf(request, requestScope);
    const language = this.inLanguage(started, tag);
    return {
      reads: started.vary.pages[index],
      document: {
        specVersion: SPEC_VERSION,
        bundle: started.bundle,
        path: page.address,
        ...titled(language.pageTitles[index]),
        ...(tag === "und" ? {} : { lang: tag }),
        query: delivered.query,
        width: delivered.width,
        children: this.shown(started, this.linked(delivered.children, context), language, context),
      },
    };
  }

  private async servePage(started: Started, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest, reply: FastifyReply) {
    const produced = await this.producePage(started, requestScope, request);
    if (!produced) return this.servePageNotFound(started, requestScope, request, reply);
    return this.send(request, reply, produced);
  }

  /** Where each expression of the page document for this address is written; the not-found content's for an address no page opens. */
  private async servePageLocations(started: Started, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest, reply: FastifyReply) {
    const produced = await this.producePage(started, requestScope, request);
    if (produced) return this.sendLocations(reply, produced.reads, separateLocations(produced.document).locations);
    const { children } = await this.produceNotFound(started, requestScope, request);
    return this.sendLocations(reply, started.vary.notFound, separateLocations(children).locations);
  }

  /** What an address no page serves is answered with, for this request: the `notFound` page's query, width and nodes, or the built-in heading and sentence. */
  private async produceNotFound(
    started: Started,
    requestScope: RequestScope<FastifyRequest> | undefined,
    request: FastifyRequest,
  ): Promise<{ children: SpecNode[]; layouts: string[]; query?: Record<string, unknown>; width?: unknown }> {
    const language = this.inLanguage(started, this.languageOf(request, requestScope));
    const page = started.notFound;
    if (page === undefined) {
      const path = (request.query as Record<string, unknown>).path;
      return { children: this.builtInNotFound(language, typeof path === "string" ? path : ""), layouts: this.routes.rootLayouts };
    }
    const context = requestScope?.forRequest(request).context;
    const delivered = await page.instance.invoke(
      { request: this.requestOf(request, requestScope) as { headers: Record<string, string>; ip?: string }, defaults: this.resource.defaults },
      context,
    );
    return {
      children: this.shown(started, this.linked(delivered.children, context), language, context),
      layouts: page.layouts,
      query: delivered.query,
      width: delivered.width,
    };
  }

  /** The 404 problem of an address no page serves, with the layouts and nodes drawn for it. */
  private async servePageNotFound(started: Started, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest, reply: FastifyReply) {
    const { children, layouts, query, width } = await this.produceNotFound(started, requestScope, request);
    this.addVary(reply, started.vary.notFound);
    return this.stampClock(reply)
      .code(404)
      .header("cache-control", "private, no-cache")
      .type("application/problem+json; charset=utf-8")
      .send(
        JSON.stringify({
          type: "about:blank",
          title: "Not Found",
          status: 404,
          ...(query === undefined ? {} : { query, width }),
          layouts,
          children: separateLocations(children).spec,
        }),
      );
  }

  /** The heading and the sentence drawn where the application writes none, in the request's language. */
  private builtInNotFound(language: InLanguage, path: string): SpecNode[] {
    const { own, sets } = language.texts;
    const sentence = sets[own]?.noPageAt;
    return [
      { type: "text", text: { set: own, key: "notFound" }, style: "title", fill: false },
      ...(sentence === undefined ? [] : [{ type: "text", text: { ...sentence, values: { path: { value: path } } }, fill: false }]),
    ];
  }

  /** The index of the page an address opens, matched by segments; -1 for none. */
  private pageAt(address: string): number {
    const matched = matchPage(
      this.routes.pages.map(({ address: own }) => own),
      address,
    );
    return matched === undefined ? -1 : this.routes.pages.findIndex(({ address: own }) => own === matched.path);
  }

  /** The page `notFound` names, which a router holds. */
  private notFoundPage(): RoutedPage | undefined {
    if (this.resource.notFound == null) return undefined;
    const instance = this.ctx.resolveRef(this.resource.notFound, isPage, () => `'notFound' of ${this.owner}`, "Ui.Page");
    const page = this.routes.routed(instance);
    if (page === undefined) {
      throw new RuntimeError(
        "ERR_UI_PAGE_UNROUTED",
        `${this.owner}: 'notFound' names a page no router of the application holds. Add the page to a router the application reaches.`,
      );
    }
    return page;
  }

  /** A document with each link by reference replaced by the address this application serves it at; one with none is logged and left out or drawn as an error. */
  private linked<T>(document: T, context: InvokeContext | undefined): T {
    return addressedLinks(
      document,
      (handle, name, of) => this.addressOf(handle, name, of),
      (message) =>
        this.ctx.log.error(
          "A link has no address in the application",
          { code: "ERR_UI_PAGE_UNROUTED", message: `${this.owner}: ${message}` },
          { context },
        ),
    );
  }

  private addressOf(handle: string, name: string | undefined, of: "page" | "router"): LinkTarget {
    const placed = this.routes.placed(handle);
    const named = name ?? "the declaration";
    if (placed === undefined) {
      return {
        dead:
          of === "page"
            ? `names ${named}, which no router of the application holds.`
            : `names ${named}, which is neither the application's router nor mounted beneath it. Mount it, or, inside a feature kind whose 'invoke:' names it, link its page at '/' by that page's own name.`,
      };
    }
    if ("page" in placed) return { address: placed.page };
    if (placed.router.front === undefined) {
      return { dead: `names ${named}, which is mounted at '${placed.router.mount}' and has no page at '/'.` };
    }
    return { address: placed.router.front };
  }

  /** Nodes as a request is sent them: every component this renderer cannot
   *  host replaced, every text translated. */
  private shown(started: Started, nodes: SpecNode[], language: InLanguage, context: InvokeContext | undefined): SpecNode[] {
    return this.resolved(nodes).map((node) => language.translator.node(started.hosted.node(node, context)) as SpecNode);
  }

  /** A document of the application with every member a controller left to it filled from `defaults`. */
  private resolved<T>(document: T, shape?: string): T {
    const schemas = {
      root: this.ctx.lookupSchema(canonicalTypeSchemaId("Ui", "SpecNode")) as Record<string, any>,
      resolve: (id: string) => this.ctx.lookupSchema(id) as Record<string, any> | undefined,
    };
    return resolvedDocument(document, this.resource.defaults, schemas, shape) as T;
  }

  private serveAsset(started: Started, request: FastifyRequest, reply: FastifyReply) {
    const params = request.params as { digest: string; "*": string };
    const asset = started.store.get(params.digest, params["*"]);
    if (!asset) {
      return notFound(reply);
    }
    reply.header("cache-control", IMMUTABLE).type(asset.mediaType);
    return reply.send(asset.body);
  }

  private serveShell(started: Started, mount: string, requestScope: RequestScope<FastifyRequest> | undefined, request: FastifyRequest, reply: FastifyReply) {
    const pathname = new URL(request.url, "http://telo.invalid").pathname;
    const path = pathname.slice(mount.length) || "/";
    if (path === "/_telo" || path.startsWith("/_telo/")) {
      return notFound(reply);
    }
    const declared = this.pageAt(path) >= 0;
    const language = this.inLanguage(started, this.languageOf(request, requestScope));
    return reply
      .code(declared ? 200 : 404)
      .header("cache-control", "no-cache")
      .header("content-security-policy", this.framing())
      .type("text/html; charset=utf-8")
      .send(language.shell);
  }
}

export async function create(resource: AppResource, ctx: ResourceContext): Promise<UiReactApp> {
  const owner = `UiReact.App '${resource.metadata.name}'`;
  const router = ctx.resolveRef(resource.router, isRouter, () => `'router' of ${owner}`, "Ui.Router");
  return new UiReactApp(resource, ctx, await RouteTable.build(nameHeld(router, resource.router, ctx), ctx, owner));
}
