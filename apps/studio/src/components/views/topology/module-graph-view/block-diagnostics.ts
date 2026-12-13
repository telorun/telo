import { summaryOfLocated, type DiagnosticsSummary } from "../../../../diagnostics-aggregate";
import { joinConcretePath, parseConcretePath } from "../../../../lib/concrete-path";
import type { SlotLayout } from "./box-geometry";

/**
 * Where a diagnostic is shown on a box: at the innermost block it falls inside
 * — a step, a list entry, an inline card — and on the box's header only when it
 * falls inside none, so each is shown once and where it points.
 *
 * Only blocks that are DRAWN claim: a shut card or a list put away draws none
 * of what is inside it, so what points there is shown on the block that is.
 */

/** The paths, below `layout`'s own, of every block it draws — a card's inner ones too, while it is open. */
export function drawnBlockPaths(layout: SlotLayout): string[] {
  const out: string[] = [];
  for (const block of layout.blocks) {
    const path = block.item ?? block.row?.path;
    if (path) out.push(path);
  }
  for (const card of layout.cards) {
    out.push(card.path);
    if (card.layout.open) for (const inner of drawnBlockPaths(card.layout)) out.push(joinConcretePath(card.path, inner));
  }
  return out;
}

const segmentsOf = (path: string): string[] => parseConcretePath(path).map(String);
const within = (segments: string[], prefix: string[]): boolean =>
  prefix.length <= segments.length && prefix.every((segment, index) => segments[index] === segment);

/**
 * The diagnostics `block` shows, from `summary` — a resource's whole list — given
 * every block drawn in it (`drawn`, all in the resource's own paths). `null`
 * is the box's header: what no block holds, and what names no path.
 */
export function diagnosticsOfBlock(
  summary: DiagnosticsSummary | null,
  block: string | null,
  drawn: readonly string[],
): DiagnosticsSummary | null {
  if (!summary) return null;
  const blocks = drawn.map(segmentsOf);
  const mine = block === null ? undefined : segmentsOf(block);
  const shown = summary.diagnostics.filter(({ diagnostic }) => {
    const path = (diagnostic.data as { path?: string } | undefined)?.path;
    const at = path ? segmentsOf(path) : undefined;
    const holders = at ? blocks.filter((candidate) => within(at, candidate)) : [];
    if (!mine) return holders.length === 0;
    return !!at && within(at, mine) && !holders.some((candidate) => candidate.length > mine.length);
  });
  return summaryOfLocated(shown);
}
