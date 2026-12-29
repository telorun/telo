/**
 * A typed binding to pdfmake: a declared document — page setup, named styles,
 * embedded fonts, and a tree of content nodes — rendered to PDF bytes.
 *
 * The node vocabulary mirrors pdfmake's document definition verbatim (see the
 * `PdfMake.Node` carrier), so an example from its documentation pastes in and
 * works. The one place it is not a mirror is where pdfmake takes a callback: a
 * manifest holds no functions and pdfmake invokes them synchronously during
 * layout, so table layout is declared as data instead.
 */

// Controller entry points. Each kind's `controllers:` candidate selects one of
// these by PURL fragment, so the whole module is one bundle and its shared
// state is one module scope.
export * as DocumentController from "./document-controller.js";

// The thread side, which serves only where this bundle was started to draw.
import "./renderer-thread.js";

// What a module drawing a PDF of its own reaches through `@telorun/pdfmake`; docs/drawing-in-a-controller.md.
export { embeddedFonts, parsedFace, type EmbeddedFonts } from "./embedded-fonts.js";
export { pdfmakeContent, type ContentSetting } from "./pdfmake-content.js";
export { missingGlyphsWarning, renderPdf, type RenderedPdf } from "./render-pdf.js";
export { openPdfRenderer, type DrawOptions, type PdfPlace, type PdfRenderer } from "./render-threads.js";
export type { Drawing } from "./renderer-thread.js";
