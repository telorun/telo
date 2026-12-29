/** A thread drawing PDFs: this bundle run again, its worker data marked. Nothing here reaches the SDK. */
import { parentPort, receiveMessageOnPort, workerData } from "node:worker_threads";
import { inRendererThread } from "./application-side.js";
import { EmbeddedFonts, ROBOTO_FILES } from "./embedded-fonts.js";
import { pdfmakeContent } from "./pdfmake-content.js";
import { renderPdf, type RenderedPdf } from "./render-pdf.js";
import type { DrawJob, Furnishing, PageReply, RendererData, ThreadReply } from "./thread-messages.js";

/** What a function drawing in a thread is given beside its input. */
export interface Drawing {
  readonly fonts: EmbeddedFonts;
  /** What a refusal names. */
  readonly owner: string;
  /** The nodes of one page's header, evaluated by the application while the thread waits. */
  readonly header?: (page: number, pageCount: number) => unknown;
  readonly footer?: (page: number, pageCount: number) => unknown;
}

type Draw = (input: unknown, drawing: Drawing) => unknown;

/** A declared document: its nodes set as pdfmake takes them, then laid out. */
async function drawDocument(definition: Record<string, unknown>, { fonts, owner, header, footer }: Drawing): Promise<RenderedPdf> {
  const styles = (definition.styles ?? {}) as Record<string, unknown>;
  const font = (definition.defaultStyle as { font?: string } | undefined)?.font;
  const set = (nodes: unknown) => pdfmakeContent(nodes, { fonts, styles, owner, font });
  const document: Record<string, unknown> = { ...definition };
  for (const key of ["content", "background"]) if (key in document) document[key] = set(document[key]);
  if (header) document.header = (page: number, pageCount: number) => set(header(page, pageCount));
  if (footer) document.footer = (page: number, pageCount: number) => set(footer(page, pageCount));
  return renderPdf(document, fonts, owner);
}

const data = workerData as RendererData;
if (inRendererThread && data.entry === import.meta.url) {
  const port = parentPort!;
  const signal = new Int32Array(data.signal);
  const files: Record<string, string> = { ...ROBOTO_FILES };
  const reply = (message: ThreadReply, transfer: ArrayBuffer[] = []) => port.postMessage(message, transfer);

  /** One page's header or footer, which pdfmake asks for without being able to wait: the thread stops until it is there. */
  const asked = (part: Furnishing) => (page: number, pageCount: number): unknown => {
    Atomics.store(signal, 0, 0);
    reply({ type: "page", part, page, pageCount });
    Atomics.wait(signal, 0, 0);
    const answer = receiveMessageOnPort(data.port)!.message as PageReply;
    if ("failed" in answer) throw new Error(`the ${part} of page ${page} could not be evaluated`);
    return answer.nodes;
  };

  port.on("message", async (job: DrawJob) => {
    try {
      Object.assign(files, job.files);
      const draw: unknown = job.module === undefined ? drawDocument : ((await import(job.module)) as Record<string, unknown>)[job.name!];
      if (typeof draw !== "function") throw new Error(`${job.owner}: ${job.module} exports no function '${job.name}'.`);
      const result = await (draw as Draw)(job.input, {
        fonts: new EmbeddedFonts(files, job.fonts, job.owner),
        owner: job.owner,
        ...(job.header && { header: asked("header") }),
        ...(job.footer && { footer: asked("footer") }),
      });
      const bytes = (result as { bytes?: unknown } | null | undefined)?.bytes;
      // Moved, not copied, where the bytes have their buffer to themselves.
      const whole = bytes instanceof Uint8Array && bytes.byteLength === bytes.buffer.byteLength;
      reply({ type: "done", result }, whole ? [bytes.buffer as ArrayBuffer] : []);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      reply({ type: "failed", ...(typeof code === "string" && { code }), message: error instanceof Error ? error.message : String(error) });
    }
  });
}
