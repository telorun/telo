---
description: "Draw a PDF from a controller of your own through @telorun/pdfmake: embedded fonts, the node vocabulary and the rendering"
sidebar_label: Drawing in a controller
---

# Drawing in a controller

A controller that builds a document itself draws it through `@telorun/pdfmake`. The pages are laid out in a worker thread, so the application goes on serving while they are. The controller takes a renderer as an effect of its `init()`:

```ts
import { openPdfRenderer, embeddedFonts, type PdfRenderer } from "@telorun/pdfmake";

async init() {
  return this.ctx.effect("PDF renderer", async () => {
    const opened = await openPdfRenderer(this.ctx);
    this.renderer = opened.result;
    return opened; // its inverse gives the renderer back
  });
}

async invoke(inputs, invokeCtx) {
  const owner = `Acme.Invoice '${this.name}'`;
  const fonts = embeddedFonts(new Map([["Brand", this.family]]), `${this.ctx.kernelInstanceId}-${this.name}`, owner);
  return this.renderer.reserve(invokeCtx, async (place) =>
    place.render(
      { content: this.nodes(inputs), defaultStyle: { font: "Brand" } },
      { fonts, owner, footer: (page, pageCount) => [{ text: `${page} / ${pageCount}` }] },
    ),
  );
}
```

The module's `imports` name `pdfmake`, and `font` where it holds a `Font.Family`.

| Export | |
| --- | --- |
| `openPdfRenderer(ctx)` | the body of an effect; its result is a `PdfRenderer` |
| `renderer.reserve(invokeCtx, work)` | waits for its turn, runs `work(place)` and gives the turn back however that ends. A cancelled `invokeCtx` leaves the queue, or ends the thread drawing for it. Read your data inside `work`, so a waiting call holds little. `ERR_RENDER_OVERLOADED` where 100 calls already wait |
| `place.render(definition, { fonts, owner, header?, footer? })` | a pdfmake document definition as `{ bytes, missingCharacters }`. `definition` holds `PdfMake.Node` values and `styles`; `header` and `footer` answer the nodes of one page, in the application's thread, and what one throws is thrown as it is |
| `place.run({ module, name }, input, { fonts, owner, header?, footer? })` | runs the function `name`, exported by the bundle at `module` (`import.meta.url`), in the thread, and answers what it returns |
| `embeddedFonts(families, key, owner)` | Roboto plus each `Font.Family` under the name nodes write in `font`. A family without a `normal` face is `ERR_FONT_FACE_MISSING`. `key` keeps the files of two resources apart, `owner` is what a refusal names. The result, `EmbeddedFonts`, gives `face(name, bold?, italics?)`, the bytes of one face, and `written(text, name?)`, the text as that font can set it |
| `missingGlyphsWarning(document, typefaces, missing)` | the warning `PdfMake.Document` logs for missing characters |

## A layout of your own in the thread

Where placing the content takes work of its own, such as measuring pieces and breaking pages, export a function from your bundle and run it with `place.run`. It is called as `name(input, { fonts, owner, header?, footer? })`, and `input` is copied to the thread: plain objects, lists, text, numbers, booleans and bytes. CEL integers arrive as numbers or `bigint`; any other value is `ERR_RENDER_FAILED` naming its place. There, `header` and `footer` wait for the application and answer the nodes of one page.

These are called inside the thread:

| Export | |
| --- | --- |
| `renderPdf(definition, fonts, owner)` | a pdfmake document definition as `{ bytes, missingCharacters }`. It lays the nodes of `definition.content` out in place, so where pdfmake put them can be read off your own objects; render an object once only |
| `pdfmakeContent(nodes, { fonts, styles, owner, font? })` | `PdfMake.Node` values in pdfmake's own form: `layout` as the functions it calls, texts as their font sets them. A `style` that `styles` lacks is `ERR_RENDER_FAILED` |
| `parsedFace(bytes, family, owner)` | a face read with `fontkit`, to measure with |

A refusal in the thread is an error with a `code`, which the application gets as that code.

**The thread has no kernel**, so your bundle must load there without `@telorun/sdk`, or a module library that loads it (`@telorun/font` among them). Import them by type only, and load them in one file, with a top-level `await` that a thread skips. The thread's worker data holds `telo.pdfmake.renderer`:

```ts
// application-side.ts
import { workerData } from "node:worker_threads";
import type * as Sdk from "@telorun/sdk";

const inRendererThread = workerData?.["telo.pdfmake.renderer"] === true;
export const sdk = inRendererThread ? (undefined as unknown as typeof Sdk) : await import("@telorun/sdk");
```

A dynamic import inside a file that also imports statically is not enough: the bundle lifts every static import to the top.
