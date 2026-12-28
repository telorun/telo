/** Where each part of a report stands: a pure walk over measured blocks, page after page. */

/** Something drawn whole: it is never cut by a page. */
export interface Piece {
  /** From the left margin. */
  readonly x: number;
  readonly width: number;
  /** In points; unknown until measured. */
  height?: number;
  /** The pdfmake node. */
  readonly node: object;
  /** Two pieces showing the same, one under the other, for one taller than a page. */
  split?(): readonly [Piece, Piece] | undefined;
  /** The same drawn smaller, so many points high, for one the titles over it leave less room. */
  lowered?(height: number): Piece;
}

export type Block = { /** Stays on the page of what follows it. */ readonly keepWithNext?: boolean } & (
  | { readonly type: "piece"; readonly piece: Piece }
  | { readonly type: "stack"; readonly gap: number; readonly blocks: readonly Block[] }
  /** Stays on one page, unless it is taller than one, the titles that stand over it counted. */
  | { readonly type: "keep"; readonly block: Block }
  /** Side by side, each running over its own pages. */
  | { readonly type: "columns"; readonly cells: readonly Block[] }
  /** Its header lines stand again on every page its rows run over, unless they take most of one. */
  | { readonly type: "table"; readonly header: readonly Block[]; readonly rows: readonly Block[] }
);

export const pieceBlock = (piece: Piece, keepWithNext?: boolean): Block => ({ type: "piece", piece, keepWithNext });
export const stack = (gap: number, blocks: readonly Block[], keepWithNext?: boolean): Block => ({ type: "stack", gap, blocks, keepWithNext });
export const keep = (block: Block): Block => ({ type: "keep", block });

export interface Placed {
  readonly page: number;
  /** From the top margin. */
  readonly y: number;
  readonly piece: Piece;
}

export class DoesNotFit extends Error {}

export type Measure = (pieces: readonly Piece[]) => Promise<void>;

/** Places a block over pages whose body is `page` points high. */
export async function paginate(block: Block, page: number, measure: Measure): Promise<Placed[]> {
  await measure(piecesOf(block).filter((piece) => piece.height === undefined));
  const placed: Placed[] = [];
  place(await fitted(block, page, measure), { page: 0, y: 0 }, page, placed);
  return placed;
}

function children(block: Block): readonly Block[] {
  switch (block.type) {
    case "piece":
      return [];
    case "stack":
      return block.blocks;
    case "keep":
      return [block.block];
    case "columns":
      return block.cells;
    case "table":
      return [...block.header, ...block.rows];
  }
}

const piecesOf = (block: Block): Piece[] => (block.type === "piece" ? [block.piece] : children(block).flatMap(piecesOf));

/** A line cut in parts is as many lines, so that the header stands over each part on a page of its own. */
const lines = (row: Block): readonly Block[] => (row.type === "stack" ? row.blocks.flatMap(lines) : [row]);

/**
 * The part of a page that titles, or the header lines of a table, may take from what stands under them;
 * past it titles are left alone and header lines written once, rather than all else cut small.
 */
const MOST_OVER = 0.5;

/**
 * The block with every piece taller than its room split until it fits. `over` is how high the titles
 * are that stay with what it begins with, which has so much less room.
 */
async function fitted(block: Block, room: number, measure: Measure, over = 0): Promise<Block> {
  const held = over > room * MOST_OVER ? 0 : over;
  /** One under another, the titles over each being those just before it, and for the first ones what is over the block. */
  const each = async (blocks: readonly Block[], gap: number, within: number, first: number): Promise<Block[]> => {
    const all: Block[] = [];
    let above = first;
    for (const child of blocks) {
      const own = await fitted(child, within, measure, above);
      all.push(own);
      above = child.keepWithNext ? above + heightOf(own) + gap : 0;
    }
    return all;
  };
  switch (block.type) {
    case "piece": {
      if (block.piece.height! <= room - held) return block;
      if (block.piece.lowered) return { ...block, piece: block.piece.lowered(room - held) };
      const halves = block.piece.split?.();
      if (!halves) return block;
      await measure(halves);
      return stack(0, await each(halves.map((half) => pieceBlock(half)), 0, room, held), block.keepWithNext);
    }
    case "stack":
      return { ...block, blocks: await each(block.blocks, block.gap, room, held) };
    case "keep": {
      const inner = await fitted(block.block, room, measure, held);
      return heightOf(inner) + held > room ? inner : { ...block, block: inner };
    }
    case "columns":
      return { ...block, cells: await Promise.all(block.cells.map((cell) => fitted(cell, room, measure, held))) };
    case "table": {
      const header = await each(block.header, 0, room, 0);
      if (total(header, 0) > room * MOST_OVER) {
        const once = (await each(block.header, 0, room, held)).map((line): Block => ({ ...line, keepWithNext: true }));
        return stack(0, [...once, ...(await each(block.rows, 0, room, 0))], block.keepWithNext);
      }
      return { ...block, header, rows: (await each(block.rows, 0, room - total(header, 0), held)).flatMap(lines) };
    }
  }
}

/** How high a block is on one unbroken page. */
function heightOf(block: Block): number {
  switch (block.type) {
    case "piece":
      return block.piece.height!;
    case "stack":
      return total(block.blocks, block.gap);
    case "keep":
      return heightOf(block.block);
    case "columns":
      return Math.max(0, ...block.cells.map(heightOf));
    case "table":
      return total(block.header, 0) + total(block.rows, 0);
  }
}

function total(blocks: readonly Block[], gap: number): number {
  return blocks.reduce((sum, block, index) => sum + heightOf(block) + (index > 0 ? gap : 0), 0);
}

/** The room a block needs on the page it starts on. */
function headOf(block: Block, page: number): number {
  switch (block.type) {
    case "piece":
      return block.piece.height!;
    case "keep": {
      const height = heightOf(block);
      return height <= page ? height : headOf(block.block, page);
    }
    case "stack":
      return block.blocks.length === 0 ? 0 : runOf(block.blocks, 0, block.gap, page);
    case "columns":
      return Math.max(0, ...block.cells.map((cell) => headOf(cell, page)));
    case "table":
      return total(block.header, 0) + (block.rows.length === 0 ? 0 : headOf(block.rows[0]!, page));
  }
}

/** The room a child needs together with those it must stay with. */
function runOf(blocks: readonly Block[], index: number, gap: number, page: number): number {
  const block = blocks[index]!;
  if (!block.keepWithNext || index + 1 === blocks.length) return headOf(block, page);
  return heightOf(block) + gap + runOf(blocks, index + 1, gap, page);
}

interface Cursor {
  readonly page: number;
  readonly y: number;
}

/** Points lost to rounding; a piece this far past the bottom still fits. */
const SLACK = 0.01;

const next = ({ page }: Cursor): Cursor => ({ page: page + 1, y: 0 });
const later = (a: Cursor, b: Cursor): Cursor => (b.page > a.page || (b.page === a.page && b.y > a.y) ? b : a);

/** The cursor, or the top of the next page where `needed` points do not fit under it. */
const roomFor = (at: Cursor, needed: number, page: number): Cursor => (at.y > 0 && at.y + needed > page + SLACK ? next(at) : at);

function place(block: Block, at: Cursor, page: number, placed: Placed[]): Cursor {
  switch (block.type) {
    case "piece": {
      const height = block.piece.height!;
      if (height > page + SLACK) throw new DoesNotFit();
      const from = roomFor(at, height, page);
      placed.push({ ...from, piece: block.piece });
      return { page: from.page, y: from.y + height };
    }
    case "stack": {
      let cursor = at;
      for (const [index, child] of block.blocks.entries()) {
        let from = cursor.y > 0 && index > 0 ? { page: cursor.page, y: cursor.y + block.gap } : cursor;
        if (child.keepWithNext) from = roomFor(from, Math.min(runOf(block.blocks, index, block.gap, page), page), page);
        cursor = place(child, from, page, placed);
      }
      return cursor;
    }
    case "keep": {
      const height = heightOf(block);
      return place(block.block, height <= page ? roomFor(at, height, page) : at, page, placed);
    }
    case "columns":
      return block.cells.reduce((end, cell) => later(end, place(cell, at, page, placed)), at);
    case "table": {
      const headed = (from: Cursor) => block.header.reduce((cursor, line) => place(line, cursor, page, placed), from);
      let cursor = headed(roomFor(at, Math.min(headOf(block, page), page), page));
      for (const row of block.rows) {
        if (cursor.y + heightOf(row) > page + SLACK) cursor = headed(next(cursor));
        cursor = place(row, cursor, page, placed);
      }
      return cursor;
    }
  }
}
