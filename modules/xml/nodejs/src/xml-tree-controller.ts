import type { ResourceManifest } from "@telorun/sdk";
import { attributesOf, SaxSession } from "./sax-session.js";
import { textSlices } from "./source-text.js";

interface ParseResource extends ResourceManifest {
  maxBytes?: number;
}

export interface TreeAttribute {
  name: string;
  namespace?: string;
  prefix?: string;
  value: string;
}

export type TreeNode =
  | { type: "element"; name: string; namespace?: string; prefix?: string; attributes: TreeAttribute[]; children: TreeNode[] }
  | { type: "text" | "comment"; text: string }
  | { type: "processingInstruction"; target: string; text: string };

export interface TreeDocument {
  root: TreeNode;
  before: TreeNode[];
  after: TreeNode[];
}

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

async function readTree(content: unknown, maxBytes: number): Promise<TreeDocument> {
  const open: Extract<TreeNode, { type: "element" }>[] = [];
  const before: TreeNode[] = [];
  const after: TreeNode[] = [];
  let root: TreeNode | undefined;
  const place = (node: TreeNode) => {
    const parent = open[open.length - 1];
    if (parent) {
      const last = parent.children[parent.children.length - 1];
      if (node.type === "text" && last?.type === "text") last.text += node.text;
      else parent.children.push(node);
    } else (root === undefined ? before : after).push(node);
  };
  const session = new SaxSession({
    open(tag) {
      const element: Extract<TreeNode, { type: "element" }> = {
        type: "element",
        name: tag.local,
        ...(tag.uri ? { namespace: tag.uri } : {}),
        ...(tag.prefix ? { prefix: tag.prefix } : {}),
        attributes: attributesOf(tag).map((a) => ({
          name: a.local,
          ...(a.uri ? { namespace: a.uri } : {}),
          ...(a.prefix ? { prefix: a.prefix } : {}),
          value: a.value,
        })),
        children: [],
      };
      if (open.length === 0) root = element;
      else place(element);
      open.push(element);
    },
    close() {
      open.pop();
    },
    text(text) {
      if (open.length > 0) place({ type: "text", text });
    },
    comment: (text) => place({ type: "comment", text }),
    instruction: (target, body) => place({ type: "processingInstruction", target, text: body }),
  });
  for await (const slice of textSlices(content, maxBytes)) session.write(slice);
  session.close();
  return { root: root!, before, after };
}

export async function create(resource: ParseResource) {
  const maxBytes = resource.maxBytes ?? DEFAULT_MAX_BYTES;
  return {
    async invoke({ content }: { content: unknown }): Promise<{ document: TreeDocument }> {
      return { document: await readTree(content, maxBytes) };
    },
  };
}
