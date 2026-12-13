import { buildLineOffsets, offsetToPosition, type AstMap } from "@telorun/analyzer";
import { stringify } from "yaml";
import type { ReplaceRange } from "../types.js";

/** The keys a declaration holds before its members are written. */
const WRITTEN_BESIDE = new Set(["kind", "metadata"]);

/** Whether the block map `container` is a declaration with nothing written
 *  beyond its `kind` and `metadata`. */
export function startsDeclaration(text: string, container: AstMap): boolean {
  if (text[container.range[0]] === "{") return false;
  return container.entries.every(
    (pair) => pair.key.kind === "scalar" && WRITTEN_BESIDE.has(String(pair.key.value)),
  );
}

/**
 * The edit writing `members` into the declaration `container` holds, after
 * its last entry at its keys' indentation: what a new declaration of the kind
 * is written with (`AnalysisRegistry.newDeclaration`). Undefined when there is
 * nothing to write. `hostIndent` is the leading whitespace a host adds to each
 * continuation line of the text it inserts: it is taken off the indentation, for
 * members folded into a completion's own text.
 */
export function newDeclarationEdit(
  text: string,
  container: AstMap,
  members: Record<string, unknown>,
  hostIndent = 0,
): { range: ReplaceRange; newText: string } | undefined {
  const first = container.entries[0];
  const last = container.entries[container.entries.length - 1];
  if (!first || !last || Object.keys(members).length === 0) return undefined;
  const offsets = buildLineOffsets(text);
  const indent = " ".repeat(Math.max(0, offsetToPosition(first.key.range[0], offsets).character - hostIndent));
  const lines = stringify(members, { lineWidth: 0 })
    .trimEnd()
    .split("\n")
    .map((line) => indent + line);
  // On the line after the last entry, so the edit never touches the kind's own
  // value; a block collection's range runs past its trailing line break.
  let end = (last.value ?? last.key).range[1];
  while (end > 0 && /\s/.test(text[end - 1]!)) end--;
  const lineEnd = text.indexOf("\n", end);
  const at = offsetToPosition(lineEnd < 0 ? text.length : lineEnd + 1, offsets);
  const newText = lineEnd < 0 ? `\n${lines.join("\n")}` : `${lines.join("\n")}\n`;
  return { range: { start: at, end: at }, newText };
}
