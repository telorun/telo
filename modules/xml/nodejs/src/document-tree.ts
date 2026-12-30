/** A whole document as a DOM, for XPath to read. */
import { DOMImplementation } from "@xmldom/xmldom";
import { attributesOf, SaxSession } from "./sax-session.js";
import { textSlices } from "./source-text.js";

const implementation = new DOMImplementation();

/** The document's element, with everything beneath it and beside it. */
export async function readDocumentElement(content: string | Uint8Array, charset?: string): Promise<Element> {
  const document = implementation.createDocument(null as unknown as string, "") as unknown as Document;
  const open: Element[] = [];
  const parent = (): Node => open[open.length - 1] ?? document;
  const session = new SaxSession({
    open(tag) {
      const element = document.createElementNS(tag.uri || null, tag.name);
      for (const a of attributesOf(tag)) element.setAttributeNS(a.uri || null, a.name, a.value);
      parent().appendChild(element);
      open.push(element);
    },
    close() {
      open.pop();
    },
    text(text) {
      const element = open[open.length - 1];
      if (!element) return;
      const last = element.lastChild;
      if (last?.nodeType === 3) (last as Text).appendData(text);
      else element.appendChild(document.createTextNode(text));
    },
    comment(text) {
      parent().appendChild(document.createComment(text));
    },
    instruction(target, body) {
      parent().appendChild(document.createProcessingInstruction(target, body));
    },
  });
  for await (const slice of textSlices(content, undefined, charset)) session.write(slice);
  session.close();
  return document.documentElement!;
}
