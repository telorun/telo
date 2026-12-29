import { serializePattern, type TextRecord } from "@telorun/sdk";
import { expression } from "./page-expressions.js";

/** A node as `Ui.SpecNode` describes it. */
export type SpecNode = { type: string } & Record<string, unknown>;

/** A text, or one with the expressions its placeholders hold. */
export type NodeText = TextRecord | { text: TextRecord; values: Record<string, unknown> } | { set: string; key: string };

export const textNode = (text: NodeText, style?: string): SpecNode => ({ type: "text", fill: false, text, ...(style && { style }) });

/** Words already written in the viewer's language. */
export const writtenText = (words: string): TextRecord => ({ text: serializePattern(words === "" ? [] : [words]), context: null, lang: "und", computed: false });

/** One of the texts `ui` holds itself, which the page has. */
export const pageText = (key: string): NodeText => ({ set: "Ui.Translations", key });

export const stackNode = (children: readonly SpecNode[], style?: string): SpecNode => ({ type: "stack", fill: false, press: null, ...(style && { style }), children });

const valueNode = (source: string, style?: string): SpecNode => ({ type: "value", fill: false, value: expression(source), present: { type: "string" }, labels: [], ...(style && { style }) });

/** What a query shows until it is answered, and when it is refused: `head` stands over both, except where the answer drawn above a failure has written it. */
export const queryStates = (head: readonly SpecNode[] = []) => ({
  loading: [...head, textNode(pageText("loading"), "muted")],
  failure: [...head.map((node) => ({ ...node, visible: expression("data == null") })), stackNode([valueNode("error.code", "strong"), valueNode("error.message")], "danger")],
});
