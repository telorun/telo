import { buildCelSegments, buildLineOffsets, offsetToPosition } from "@telorun/analyzer";
import { celSegmentTokens } from "../cel/tokens.js";
import type { SemanticToken } from "../types.js";

/**
 * Tokens for the text of one tagged scalar edited on its own — a form field's
 * `!cel` body or `!interpolate` text — positioned in that text. The same
 * regions and the same token builder `buildSemanticTokens` runs over a document,
 * so a field is coloured as the source view colours it; with no scope query,
 * names colour syntactically.
 */
export function celFieldSemanticTokens(source: string, tag: string): SemanticToken[] {
  const lineOffsets = buildLineOffsets(source);
  const tokens: SemanticToken[] = [];
  for (const segment of buildCelSegments(source, 0, `!${tag}`, source)) {
    for (const span of celSegmentTokens(source, segment, undefined)) {
      const start = offsetToPosition(span.range[0], lineOffsets);
      const end = offsetToPosition(span.range[1], lineOffsets);
      if (start.line !== end.line) continue;
      tokens.push({
        line: start.line,
        character: start.character,
        length: end.character - start.character,
        type: span.type,
      });
    }
  }
  return tokens;
}
