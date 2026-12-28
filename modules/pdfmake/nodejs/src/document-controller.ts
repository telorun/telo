import type { FamilyHandle } from "@telorun/font";
import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { font } from "./application-side.js";
import { embeddedFonts, type EmbeddedFonts } from "./embedded-fonts.js";
import { missingGlyphsWarning } from "./render-pdf.js";
import { openPdfRenderer, type PdfRenderer } from "./render-threads.js";

interface DocumentResource {
  metadata: { name: string; module?: string };
  content: unknown;
  background?: unknown;
  header?: unknown;
  footer?: unknown;
  pageSize?: unknown;
  pageOrientation?: string;
  pageMargins?: number[];
  defaultStyle?: Record<string, unknown>;
  styles?: Record<string, unknown>;
  fonts?: Record<string, unknown>;
  images?: Record<string, string>;
  info?: Record<string, string>;
  compress?: boolean;
  userPassword?: string;
  ownerPassword?: string;
}

interface DocumentOutputs {
  bytes: Uint8Array;
  missingCharacters: readonly string[];
}

/**
 * Renders a declared document to PDF bytes through pdfmake.
 *
 * The expression-bearing fields are expanded PER INVOCATION against that
 * call's `inputs`, which is what makes one document resource a report template
 * rather than one fixed document: the same declaration renders a different
 * customer's rows each time it is invoked.
 *
 * Embedded fonts are handed to pdfmake through its virtual filesystem under
 * synthesized names. The bytes come from a referenced `Font.Family`, so a brand
 * font is declared once for everything that embeds, serves or measures it.
 *
 * A font is judged when the resource is created: the faces are known before
 * anything renders, so an app whose document can never produce a PDF does not boot.
 */
class PdfMakeDocument implements ResourceInstance<Record<string, unknown>, DocumentOutputs> {
  private readonly owner: string;
  private readonly families: Map<string, FamilyHandle>;
  private readonly fonts: EmbeddedFonts;
  private renderer!: PdfRenderer;

  constructor(
    private readonly ctx: ResourceContext,
    private readonly resource: DocumentResource,
  ) {
    const { metadata } = resource;
    this.owner = `PdfMake.Document "${metadata.name}"`;
    this.families = resolveFamilies(resource, ctx);
    this.fonts = embeddedFonts(this.families, `${ctx.kernelInstanceId}-${metadata.module}-${metadata.name}`, this.owner);
  }

  async init() {
    return this.ctx.effect("PDF renderer", async () => {
      const opened = await openPdfRenderer(this.ctx);
      this.renderer = opened.result;
      return opened;
    });
  }

  async invoke(inputs: Record<string, unknown>, invokeCtx?: InvokeContext): Promise<DocumentOutputs> {
    const { resource, ctx, owner, fonts } = this;
    const scope = { inputs: inputs ?? {} };
    const nodes = (value: unknown, bindings: Record<string, unknown>) => (value === undefined ? undefined : ctx.expandValue(value, bindings));
    /** A header or footer, evaluated for each page over its number and the count. */
    const perPage = (value: unknown) =>
      value === undefined ? undefined : (page: number, pageCount: number) => nodes(value, { ...scope, page: BigInt(page), pageCount: BigInt(pageCount) });

    // Its turn is waited for before the content is evaluated, so a waiting call holds little.
    const { bytes, missingCharacters } = await this.renderer.reserve(invokeCtx, (place) => {
      const margins = resource.pageMargins;
      const definition: Record<string, unknown> = {
        content: nodes(resource.content, scope),
        background: nodes(resource.background, scope),
        pageSize: resource.pageSize,
        pageOrientation: resource.pageOrientation,
        // pdfmake takes one value for all four as a number, and no list of one.
        pageMargins: margins?.length === 1 ? margins[0] : margins,
        defaultStyle: resource.defaultStyle,
        styles: resource.styles,
        images: resource.images,
        info: resource.info,
        compress: resource.compress,
        userPassword: resource.userPassword,
        ownerPassword: resource.ownerPassword,
      };
      for (const key of Object.keys(definition)) {
        if (definition[key] === undefined) delete definition[key];
      }
      const header = perPage(resource.header);
      const footer = perPage(resource.footer);
      return place.render(definition, { fonts, owner, ...(header && { header }), ...(footer && { footer }) });
    });
    if (missingCharacters.length > 0) {
      const typefaces = ["Roboto", ...[...this.families.values()].map(({ family }) => family)];
      ctx.log.warn(missingGlyphsWarning(owner, typefaces, missingCharacters));
    }
    return { bytes, missingCharacters };
  }

  snapshot(): Record<string, unknown> {
    return { fonts: ["Roboto", ...this.families.keys()] };
  }
}

/** The families the document's `fonts` name; one that names none fails when the resource is created. */
function resolveFamilies(resource: DocumentResource, ctx: ResourceContext): Map<string, FamilyHandle> {
  return new Map(
    Object.entries(resource.fonts ?? {}).map(([name, reference]) => [
      name,
      ctx.resolveRef(reference, font.isFamilyHandle, () => `PdfMake.Document "${resource.metadata.name}": font '${name}'`, "Font.Family"),
    ]),
  );
}

export function register(): void {}

export async function create(
  resource: DocumentResource,
  ctx: ResourceContext,
): Promise<PdfMakeDocument> {
  return new PdfMakeDocument(ctx, resource);
}
