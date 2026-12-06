import { XML_NS } from "./sax-session.js";

const TEXT = /[&<>]/g;
const ATTRIBUTE = /[&<>"\t\n\r]/g;
const TEXT_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const ATTRIBUTE_ESCAPES: Record<string, string> = { ...TEXT_ESCAPES, '"': "&quot;", "\t": "&#9;", "\n": "&#10;", "\r": "&#13;" };

export const escapeText = (text: string): string => text.replace(TEXT, (c) => TEXT_ESCAPES[c]!);
const escapeAttribute = (text: string): string => text.replace(ATTRIBUTE, (c) => ATTRIBUTE_ESCAPES[c]!);

function write(node: Node, scope: ReadonlyMap<string, string>, out: string[]): void {
  switch (node.nodeType) {
    case 1: {
      const element = node as Element;
      const inner = new Map(scope);
      const declarations: string[] = [];
      const declare = (prefix: string, uri: string) => {
        if ((inner.get(prefix) ?? "") === uri) return;
        inner.set(prefix, uri);
        declarations.push(` ${prefix === "" ? "xmlns" : `xmlns:${prefix}`}="${escapeAttribute(uri)}"`);
      };
      declare(element.prefix ?? "", element.namespaceURI ?? "");
      const attributes: string[] = [];
      for (let i = 0; i < element.attributes.length; i++) {
        const a = element.attributes.item(i)!;
        if (a.namespaceURI && a.prefix && a.namespaceURI !== XML_NS) declare(a.prefix, a.namespaceURI);
        attributes.push(` ${a.name}="${escapeAttribute(a.value)}"`);
      }
      out.push(`<${element.tagName}`, ...declarations, ...attributes);
      if (!element.firstChild) {
        out.push("/>");
        return;
      }
      out.push(">");
      for (let child: Node | null = element.firstChild; child; child = child.nextSibling) write(child, inner, out);
      out.push(`</${element.tagName}>`);
      return;
    }
    case 3:
    case 4:
      out.push(escapeText(node.nodeValue ?? ""));
      return;
    case 8:
      out.push(`<!--${node.nodeValue ?? ""}-->`);
      return;
    case 7: {
      const pi = node as ProcessingInstruction;
      out.push(`<?${pi.target}${pi.data ? ` ${pi.data}` : ""}?>`);
      return;
    }
  }
}

/** A node as markup that reads back as the same node: namespaces its subtree uses but does not declare are declared on the way. */
export function serializeNode(node: Node): string {
  const out: string[] = [];
  write(node, new Map([["xml", XML_NS]]), out);
  return out.join("");
}
