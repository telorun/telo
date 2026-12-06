import { SaxesParser, type SaxesTagNS, type SaxesAttributeNS } from "saxes";
import { xmlError, ERR_XML_ENTITY_REFUSED, ERR_XML_MALFORMED } from "./xml-error.js";

export const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

export interface SaxHandlers {
  open(tag: SaxesTagNS): void;
  close(tag: SaxesTagNS): void;
  text(text: string): void;
  comment(text: string): void;
  instruction(target: string, body: string): void;
}

/** A tag's attributes without the namespace declarations, which XML's data model keeps apart. */
export function attributesOf(tag: SaxesTagNS): SaxesAttributeNS[] {
  return Object.values(tag.attributes).filter((a) => a.uri !== XMLNS_NS);
}

/**
 * A namespace-aware parser that never expands a declared entity and never loads
 * an external one: a DOCTYPE declaring an entity is refused, and so is a
 * reference its external subset would have had to define.
 */
export class SaxSession {
  private readonly parser = new SaxesParser({ xmlns: true, position: true });
  private failure: Error | undefined;
  private externalSubset = false;

  constructor(handlers: SaxHandlers) {
    const parser = this.parser;
    parser.on("error", (error) => {
      this.failure ??= this.malformed(error);
    });
    parser.on("doctype", (text) => {
      // Read raw: stripping comments by pattern would let a quoted "<!--" … "-->" hide a declaration.
      if (/<!ENTITY/.test(text)) {
        throw xmlError(ERR_XML_ENTITY_REFUSED, "The DOCTYPE declares an entity, which is refused: entities are never expanded.");
      }
      this.externalSubset = /^\s*[^\s>[]+\s+(SYSTEM|PUBLIC)\b/.test(text);
    });
    parser.on("opentag", (tag) => handlers.open(tag));
    parser.on("closetag", (tag) => handlers.close(tag));
    parser.on("text", (text) => handlers.text(text));
    parser.on("cdata", (text) => handlers.text(text));
    parser.on("comment", (text) => handlers.comment(text));
    parser.on("processinginstruction", (pi) => handlers.instruction(pi.target, pi.body));
  }

  private malformed(error: Error): Error {
    const unresolved = /entity/i.test(error.message);
    if (unresolved && this.externalSubset) {
      return xmlError(ERR_XML_ENTITY_REFUSED, "The document refers to an entity its external DTD would define; external entities are refused.");
    }
    return xmlError(ERR_XML_MALFORMED, `The document is not well-formed XML: ${error.message.replace(/\s+/g, " ").trim()}`, {
      line: this.parser.line,
      column: this.parser.column,
    });
  }

  write(text: string): void {
    this.parser.write(text);
    if (this.failure) throw this.failure;
  }

  close(): void {
    this.parser.close();
    if (this.failure) throw this.failure;
  }
}
