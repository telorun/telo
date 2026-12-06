import { resolveUrl, readUrlText, type InvokeError, type UrlValue } from "@telorun/sdk";
import { DOMImplementation } from "@xmldom/xmldom";
import { extractRecord, type FieldSpec, type compileFields } from "./field-projection.js";
import type { MatchPattern, OpenElement } from "./match-pattern.js";
import { attributesOf, SaxSession, XML_NS } from "./sax-session.js";
import { serializeNode } from "./serialize.js";
import { textSlices } from "./source-text.js";
import { xmlError, ERR_XML_RECORD_TOO_LARGE } from "./xml-error.js";

export interface RecordStreamOptions {
  namespaces: Record<string, string>;
  match: MatchPattern;
  fields: ReturnType<typeof compileFields>;
  maxBytes?: number;
  maxRecordBytes: number;
  baseUrl?: UrlValue;
  label: string;
  /** Report a record that cannot be read as an item instead of failing the stream. */
  recover: boolean;
}

export type RecordItem =
  | { record: Record<string, unknown> }
  | { failure: InvokeError; text: string };

export type { FieldSpec };

const implementation = new DOMImplementation();

function resolveBase(reference: string, base: UrlValue | undefined): UrlValue | undefined {
  if (base !== undefined) return resolveUrl(base, reference);
  const read = readUrlText(reference);
  return "value" in read ? read.value : undefined;
}

interface Building {
  readonly depth: number;
  readonly document: Document;
  readonly open: (Element | undefined)[];
  readonly base: UrlValue | undefined;
  bytes: number;
  oversize: boolean;
}

/**
 * The records of a document, one at a time as the text arrives. Only the
 * element a record is being read from is held; everything else is dropped as it
 * is read, so the memory used does not grow with the document.
 */
export async function* recordStream(content: unknown, options: RecordStreamOptions): AsyncGenerator<RecordItem> {
  const namespaces = { ...options.namespaces, xml: XML_NS };
  const stack: OpenElement[] = [];
  const bases: (UrlValue | undefined)[] = [];
  let building: Building | undefined;
  let ready: RecordItem[] = [];

  const tooLarge = () =>
    xmlError(ERR_XML_RECORD_TOO_LARGE, `${options.label}: a record is larger than maxRecordBytes (${options.maxRecordBytes}).`, { maxRecordBytes: options.maxRecordBytes });

  const grow = (by: number) => {
    if (!building || building.oversize) return;
    building.bytes += by;
    if (building.bytes <= options.maxRecordBytes) return;
    if (!options.recover) throw tooLarge();
    building.oversize = true;
  };

  const finish = (record: Building) => {
    const element = record.document.documentElement!;
    if (record.oversize) {
      ready.push({ failure: tooLarge(), text: "" });
      return;
    }
    try {
      ready.push({
        record: extractRecord(options.fields, element, namespaces, { base: record.base }, options.label),
      });
    } catch (error) {
      if (!options.recover || !(error instanceof Error) || !("code" in error)) throw error;
      ready.push({ failure: error as InvokeError, text: serializeNode(element) });
    }
  };

  const session = new SaxSession({
    open(tag) {
      const attributes = attributesOf(tag);
      stack.push({ local: tag.local, uri: tag.uri, attributes: attributes.map((a) => ({ local: a.local, uri: a.uri, value: a.value })) });
      const written = attributes.find((a) => a.uri === XML_NS && a.local === "base");
      const parent = bases[bases.length - 1] ?? options.baseUrl;
      bases.push(written ? (resolveBase(written.value.trim(), parent) ?? parent) : parent);
      let current = building;
      if (!current) {
        if (!options.match.matches(stack)) return;
        current = building = {
          depth: stack.length - 1,
          document: implementation.createDocument(null as unknown as string, "") as unknown as Document,
          open: [],
          base: parent,
          bytes: 0,
          oversize: false,
        };
      }
      grow(tag.name.length + attributes.reduce((n, a) => n + a.name.length + a.value.length, 0));
      if (current.oversize) {
        current.open.push(undefined);
        return;
      }
      const element = current.document.createElementNS(tag.uri || null, tag.name);
      for (const a of attributes) element.setAttributeNS(a.uri || null, a.name, a.value);
      (current.open[current.open.length - 1] ?? current.document).appendChild(element);
      current.open.push(element);
    },
    close() {
      if (building) {
        building.open.pop();
        if (stack.length - 1 === building.depth) {
          const done = building;
          building = undefined;
          finish(done);
        }
      }
      stack.pop();
      bases.pop();
    },
    text(text) {
      if (!building) return;
      grow(Buffer.byteLength(text, "utf8"));
      const parent = building.open[building.open.length - 1];
      if (building.oversize || !parent) return;
      const last = parent.lastChild;
      if (last?.nodeType === 3) (last as Text).appendData(text);
      else parent.appendChild(building.document.createTextNode(text));
    },
    comment(text) {
      if (!building) return;
      grow(Buffer.byteLength(text, "utf8"));
      const parent = building.open[building.open.length - 1];
      if (!building.oversize && parent) parent.appendChild(building.document.createComment(text));
    },
    instruction(target, body) {
      if (!building) return;
      grow(Buffer.byteLength(target + body, "utf8"));
      const parent = building.open[building.open.length - 1];
      if (!building.oversize && parent) parent.appendChild(building.document.createProcessingInstruction(target, body));
    },
  });

  for await (const slice of textSlices(content, options.maxBytes)) {
    session.write(slice);
    if (ready.length > 0) {
      const items = ready;
      ready = [];
      yield* items;
    }
  }
  session.close();
  yield* ready;
}
