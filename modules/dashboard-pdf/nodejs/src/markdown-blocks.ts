/** A note's Markdown as the parts of a report. Nothing of it is loaded from elsewhere, and raw HTML stays text. */
import type { Definition, ListItem, Nodes, PhrasingContent, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmAutolinkLiteralFromMarkdown } from "mdast-util-gfm-autolink-literal";
import { gfmStrikethroughFromMarkdown } from "mdast-util-gfm-strikethrough";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTaskListItemFromMarkdown } from "mdast-util-gfm-task-list-item";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";
import { gfmStrikethrough } from "micromark-extension-gfm-strikethrough";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTaskListItem } from "micromark-extension-gfm-task-list-item";
import { pieceBlock, stack, type Block } from "./pagination.js";
import { tableBlock } from "./table-blocks.js";
import { lined, MUTED, paragraph, RULE, textPiece, type Run, type TextMeasuring, type TextStyle } from "./text-pieces.js";

const INDENT = 18;
/** Only an address a reader can follow from a file becomes a link. */
const LINKED = /^(?:https?:|mailto:)/i;

export function markdownBlocks(source: string, x: number, width: number, setting: TextMeasuring): Block[] {
  const root = fromMarkdown(source, {
    extensions: [gfmAutolinkLiteral(), gfmStrikethrough(), gfmTable(), gfmTaskListItem()],
    mdastExtensions: [gfmAutolinkLiteralFromMarkdown(), gfmStrikethroughFromMarkdown(), gfmTableFromMarkdown(), gfmTaskListItemFromMarkdown()],
  });
  const definitions = new Map<string, Definition>();
  const collect = (node: Nodes): void => {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if ("children" in node) node.children.forEach(collect);
  };
  collect(root);
  return new Reading(setting, definitions).blocks(root.children, x, width, {});
}

class Reading {
  constructor(
    private readonly setting: TextMeasuring,
    private readonly definitions: ReadonlyMap<string, Definition>,
  ) {}

  blocks(nodes: readonly RootContent[], x: number, width: number, style: TextStyle): Block[] {
    return nodes.flatMap((node) => this.block(node, x, width, style));
  }

  private block(node: RootContent, x: number, width: number, style: TextStyle): Block[] {
    const { size } = this.setting;
    switch (node.type) {
      case "paragraph":
        return [pieceBlock(paragraph(x, width, this.runs(node.children, {}), this.setting, style))];
      case "heading": {
        const fontSize = size * Math.max(1, 1.6 - 0.2 * (node.depth - 1));
        return [pieceBlock(paragraph(x, width, this.runs(node.children, {}), this.setting, { ...style, fontSize, bold: true }), true)];
      }
      case "blockquote":
        return this.blocks(node.children, x + INDENT, width - INDENT, { ...style, color: MUTED });
      case "list":
        return [
          stack(
            2,
            node.children.map((item, index) => this.item(item, node.ordered ? `${(node.start ?? 1) + index}.` : "•", x, width, style)),
          ),
        ];
      case "code":
        return [stack(0, node.value.split("\n").map((line) => pieceBlock(textPiece(x, width, lined([{ text: line || " ", background: "#f1f3f4" }], width, this.setting, style), (runs) => ({ text: runs, preserveLeadingSpaces: true, ...style })))))];
      case "thematicBreak":
        return [pieceBlock({ x, width, node: { canvas: [{ type: "line", x1: 0, y1: 4, x2: width, y2: 4, lineWidth: 0.5, lineColor: RULE }] } })];
      case "table": {
        const [head, ...body] = node.children.map((row) => row.children.map((cell) => ({ runs: this.runs(cell.children, {}) })));
        const aligns = head!.map((_, column) => node.align?.[column] ?? "left");
        const full = (line: typeof head) => aligns.map((align, column) => ({ align, runs: line![column]?.runs ?? [] }));
        return [tableBlock({ head: [full(head)], body: body.map(full), aligns, headings: 0 }, x, width, this.setting)];
      }
      case "html":
        return [pieceBlock(paragraph(x, width, [{ text: node.value }], this.setting, style))];
      default:
        return [];
    }
  }

  /** A list item: its marker beside its first paragraph, the rest under it. */
  private item(item: ListItem, bullet: string, x: number, width: number, style: TextStyle): Block {
    const marker = typeof item.checked === "boolean" ? (item.checked ? "[x]" : "[ ]") : bullet;
    const [first, ...rest] = item.children;
    const opening = first?.type === "paragraph" ? this.runs(first.children, {}) : [{ text: " " }];
    const under = first?.type === "paragraph" ? rest : item.children;
    const marked = textPiece(x, width, lined(opening, width - INDENT, this.setting, style), (runs, starts) => ({
      columns: [
        { width: INDENT, text: starts ? marker : "", ...style },
        { width: width - INDENT, text: runs, ...style },
      ],
      columnGap: 0,
    }));
    return stack(2, [pieceBlock(marked), ...this.blocks(under, x + INDENT, width - INDENT, style)]);
  }

  private runs(nodes: readonly PhrasingContent[], style: Omit<Run, "text">): Run[] {
    return nodes.flatMap((node): Run[] => {
      switch (node.type) {
        case "text":
        case "html":
          return [{ ...style, text: node.value.replace(/\n/g, " ") }];
        case "inlineCode":
          return [{ ...style, text: node.value, background: "#f1f3f4" }];
        case "break":
          return [{ ...style, text: "\n" }];
        case "strong":
          return this.runs(node.children, { ...style, bold: true });
        case "emphasis":
          return this.runs(node.children, { ...style, italics: true });
        case "delete":
          return this.runs(node.children, { ...style, decoration: "lineThrough" });
        case "link":
          return this.runs(node.children, linked(style, node.url));
        case "linkReference":
          return this.runs(node.children, linked(style, this.definitions.get(node.identifier)?.url));
        case "image":
        case "imageReference":
          return node.alt ? [{ ...style, text: node.alt }] : [];
        default:
          return [];
      }
    });
  }
}

const linked = (style: Omit<Run, "text">, url: string | undefined): Omit<Run, "text"> =>
  url && LINKED.test(url) ? { ...style, link: url, color: "#1a5fb4", decoration: "underline" } : style;
