import type { DashboardCatalog, DrawingOptions, Principal, ReadRequest } from "@telorun/dashboard";
import type { FamilyHandle } from "@telorun/font";
import { missingGlyphsWarning, openPdfRenderer, type PdfRenderer, type RenderedPdf } from "@telorun/pdfmake";
import type { DataValidator, InvokeContext, ResourceContext, ResourceInstance, TextRecord } from "@telorun/sdk";
import type { ChartCells } from "@telorun/visualization";
import { dashboard as dashboards, font, sdk } from "./application-side.js";
import { sampleLetter } from "./language-coverage.js";
import { paperOf, type PageFields } from "./paper.js";
import { cutTables } from "./report-cut.js";
import type { ReportInput } from "./report-document.js";
import { GRID_GAP } from "./report-layout.js";
import { Typeface } from "./typeface.js";

interface RenderResource extends PageFields {
  readonly metadata: { readonly name: string; readonly module?: string };
  readonly catalog: unknown;
  readonly header?: unknown;
  readonly footer?: unknown;
  readonly font?: { readonly family?: unknown; readonly size?: number | null } | null;
  readonly locale?: unknown;
}

type Inputs = ReadRequest & { dashboard: string; principal: Principal };

/** How high a chart is where the page has room, in points, and the most of a page's body it takes. */
const CHART_HEIGHT = 220;
const CHART_SHARE = 0.7;

class Render implements ResourceInstance<Inputs, object> {
  private readonly owner: string;
  private readonly catalog: DashboardCatalog;
  private readonly typeface: Typeface;
  private locales!: DataValidator;
  private renderer!: PdfRenderer;

  constructor(
    private readonly resource: RenderResource,
    private readonly ctx: ResourceContext,
  ) {
    this.owner = `DashboardPdf.Render '${resource.metadata.name}'`;
    this.catalog = ctx.resolveRef(
      resource.catalog,
      (value): value is DashboardCatalog => dashboards.isDashboardCatalog(value),
      () => `${this.owner}: 'catalog'`,
      "Dashboards.Catalog",
    );
    const family: FamilyHandle | undefined =
      resource.font?.family != null ? ctx.resolveRef(resource.font.family, font.isFamilyHandle, () => `${this.owner}: 'font.family'`, "Font.Family") : undefined;
    const { metadata } = resource;
    this.typeface = Typeface.of(family, `${ctx.kernelInstanceId}-${metadata.module}-${metadata.name}`, this.owner);
  }

  async init() {
    this.judge();
    return this.ctx.effect("PDF renderer", async () => {
      const opened = await openPdfRenderer(this.ctx);
      this.renderer = opened.result;
      return opened;
    });
  }

  private judge(): void {
    this.locales = this.ctx.createSchemaValidator({ type: "string", format: "language-tag" });
    // A language known before any call is judged here, a computed one when it is computed.
    const { locale } = this.resource;
    if (locale !== undefined && locale !== null && typeof locale !== "string") return;
    const lang = this.language(locale);
    const refusal = this.unwritable(lang);
    if (refusal) throw new sdk.RuntimeError("ERR_FONT_LANGUAGE_UNSUPPORTED", refusal);
  }

  /** Why the typeface cannot write the language at all, where it cannot. */
  private unwritable(lang: string): string | undefined {
    const letter = sampleLetter(lang);
    if (letter === undefined || this.typeface.holds(letter)) return undefined;
    const { name } = this.typeface;
    const used = this.resource.font?.family != null ? `${name}, the type of 'font.family'` : "Roboto, the type used without 'font.family'";
    return `${this.owner} is written in '${lang}', and ${used}, holds no letter of it. Give 'font.family' a Font.Family that does.`;
  }

  async invoke(inputs: Inputs, invokeCtx?: InvokeContext) {
    const { resource, ctx, owner } = this;
    const scope = { inputs };
    const expanded = (value: unknown) => (value === undefined || value === null ? undefined : ctx.expandValue(value, scope));
    const lang = this.language(expanded(resource.locale));
    const refusal = this.unwritable(lang);
    if (refusal) throw new sdk.InvokeError("ERR_FONT_LANGUAGE_UNSUPPORTED", refusal);
    const paper = paperOf(resource, owner);
    const size = resource.font?.size ?? 12;
    const { typeface } = this;
    /** A header or footer, evaluated for each page over its number and the count. */
    const perPage = (value: unknown) =>
      value === undefined || value === null
        ? undefined
        : (page: number, pageCount: number) => ctx.expandValue(value, { ...scope, page: BigInt(page), pageCount: BigInt(pageCount) });
    const header = perPage(resource.header);
    const footer = perPage(resource.footer);

    const { dashboard: name, principal, ...request } = inputs;
    const open = await this.catalog.open({ dashboard: name, principal }, invokeCtx);
    try {
      // The turn is waited for once the viewer is judged and before a dataset is read.
      return await this.renderer.reserve(invokeCtx, async (place) => {
        const tables = new Map<number, ChartCells>();
        const style: DrawingOptions = {
          width: paper.body.width,
          gap: GRID_GAP,
          height: Math.min(CHART_HEIGHT, Math.floor(paper.body.height * CHART_SHARE)),
          fontSize: size,
          lang,
          measure: async ({ strings, style }) => ({ family: typeface.name, widths: strings.map((text) => typeface.width(text, size, style === "bold")) }),
          onTable: (panel, cells) => void tables.set(panel, cells),
        };
        const drawn = await dashboards.drawDashboard(open, request, style, ctx, invokeCtx);
        // Handed back between the drawing and what is sent to the thread.
        await new Promise((resume) => setImmediate(resume));
        const words = this.words(lang);
        const cut = cutTables(tables);
        const notes: [number, string][] = [...cut.left].map(([panel, { count, total }]) => [panel, words.rowsLeftOut(count, total)]);
        drawn.panels.forEach((panel, at) => {
          if (panel.kind !== "Dashboards.RepeatPanel" || !panel.truncated) return;
          notes.push([at, words.leftOut(drawn.panels.filter((each) => each.parent === at).length)]);
        });
        const input: ReportInput = {
          paper,
          size,
          typeface: typeface.name,
          title: drawn.title,
          language: lang,
          // Without the rows, which no report shows and a long table holds many of.
          panels: drawn.panels.map(({ path, kind, parent, grid, row, column, columns, title, description, tabs, failure, drawable, text, picture }) => ({
            ...{ path, kind, parent, grid, row, column, columns },
            ...{ title, description, tabs, failure, drawable, text, picture },
          })),
          tables: cut.tables,
          notDrawn: words.notDrawn,
          notes,
        };
        const { bytes, missingCharacters } = await place.run<RenderedPdf>({ module: import.meta.url, name: "layOutReport" }, input, {
          fonts: typeface.fonts,
          owner,
          ...(header && { header }),
          ...(footer && { footer }),
        });
        const { dashboard, version, title, timeZone } = drawn;
        if (missingCharacters.length > 0) ctx.log.warn(missingGlyphsWarning(`${owner}: the dashboard ${dashboard}`, [typeface.name], missingCharacters));
        const truncated = cut.left.size > 0 || drawn.panels.some((panel) => panel.truncated);
        return { bytes, dashboard, version, title, timeZone, missingCharacters, truncated };
      });
    } finally {
      await open.release();
    }
  }

  private language(locale: unknown): string {
    if (locale === undefined || locale === null) {
      const { fallback } = this.ctx.translations;
      return fallback === "und" ? "en" : fallback;
    }
    try {
      this.locales.validate(locale);
    } catch (error) {
      throw new sdk.InvokeError("ERR_RENDER_FAILED", `${this.owner}: 'locale' is ${JSON.stringify(locale)}, which is no language tag.`, undefined, { cause: error });
    }
    return locale as string;
  }

  /** The report's own words, from this module's keyed texts and the application's catalogs of them. */
  private words(lang: string) {
    const { translations } = this.ctx;
    const keyed = translations.keyed()["DashboardPdf.Translations"]?.[translations.negotiate([lang])];
    const said = (key: string, values: Record<string, number> = {}): string => {
      const record: TextRecord | undefined = keyed?.[key];
      const message = record && sdk.readMessage(record.text);
      if (!record || !message?.ok) throw new sdk.RuntimeError("ERR_INVALID_VALUE", `${this.owner}: the text '${key}' cannot be read.`);
      return sdk.formatMessage(message.message, record.lang, values);
    };
    return {
      notDrawn: said("notDrawn"),
      leftOut: (count: number) => said("leftOut", { count }),
      rowsLeftOut: (count: number, total: number) => said("rowsLeftOut", { count, total }),
    };
  }
}

export async function create(resource: RenderResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new Render(resource, ctx);
}
