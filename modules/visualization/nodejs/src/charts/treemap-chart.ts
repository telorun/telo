import type { ChartKind, PreparedKind } from "../chart-kind.js";
import { baselineDrop } from "../chart-frame.js";
import { inkOn } from "../color-scale.js";
import { drawnFigure, FigureReader, inFigure } from "../figure-reader.js";
import { readHierarchy, type Branch } from "../row-hierarchy.js";
import { SceneCanvas, type DrawnDatum } from "../scene-canvas.js";
import { rectangle, type Rectangle } from "../scene-geometry.js";
import { squarifiedTiles } from "../squarified-tiles.js";

const GAP = 1;
/** Around what a branch holds, and between the edge of a tile and its words. */
const INSET = 3;
/** Too narrow for the start of a word. */
const NARROWEST = 20;

interface Tile {
  readonly branch: Branch;
  readonly area: Rectangle;
  /** Written above what it holds, or over its amount. */
  readonly named: boolean;
  readonly counted: boolean;
}

/** Tiles in tiles, the largest first; a branch holding others is a pale one with its name on top. */
export const treemapChart: ChartKind = {
  prepare(request): PreparedKind {
    const { input, texts } = request;
    const { theme } = input;
    const reader = new FigureReader(request);
    const hierarchy = readHierarchy(reader, input, "proportional");
    const { line } = reader;

    /** Every tile over an area, each named where it has room for its name and `may` be. */
    const tilesOver = (whole: Rectangle, may: (branch: Branch) => boolean): readonly Tile[] => {
      const tiles: Tile[] = [];
      const place = (branches: readonly Branch[], total: number, area: Rectangle): void => {
        const drawn = branches.filter((branch) => branch.total > 0).sort((a, b) => b.total - a.total);
        squarifiedTiles(drawn.map((branch) => branch.total), total, area).forEach((whole, index) => {
          const branch = drawn[index]!;
          const own = { x: whole.x + GAP / 2, y: whole.y + GAP / 2, width: Math.max(0, whole.width - GAP), height: Math.max(0, whole.height - GAP) };
          const holding = branch.children.length > 0;
          const named = own.width >= NARROWEST && own.height >= line * (holding ? 2 : 1) && may(branch);
          tiles.push({ branch, area: own, named, counted: named && !holding && own.height >= 2 * line });
          if (!holding) return;
          const top = named ? line : INSET;
          place(branch.children, branch.total, { x: own.x + INSET, y: own.y + top, width: Math.max(0, own.width - 2 * INSET), height: Math.max(0, own.height - top - INSET) });
        });
      };
      place(hierarchy.branches, hierarchy.total, whole);
      return tiles;
    };

    // Laid out before anything is measured: no word moves a tile.
    const offered = tilesOver(reader.area(), () => true);
    for (const { branch, named, counted } of offered) {
      if (named) texts.ask(branch.name, 600);
      if (counted) texts.ask(hierarchy.value.write(branch.total));
    }

    return {
      legend: hierarchy.legend,
      tables: reader.tables([...hierarchy.levels, hierarchy.value]),
      draw(height) {
        const area = reader.area(height);
        // At another height other tiles may have room, for names no one has measured.
        const tiles = height === input.height ? offered : tilesOver(area, (branch) => texts.asked(branch.name, 600));
        const data: DrawnDatum[] = [];
        const canvas = new SceneCanvas(data);
        tiles.forEach(({ branch, area, named, counted }, along) => {
          const datum = canvas.datum({
            ...inFigure,
            series: branch.series,
            rows: branch.rows,
            anchor: { x: area.x + area.width / 2, y: area.y + area.height / 2 },
            hit: { type: "rectangle", ...area },
            along,
            fields: () => hierarchy.fieldsOf(branch),
          });
          const holding = branch.children.length > 0;
          canvas.draw({ ...rectangle(area), fill: branch.color, ...(holding ? { opacity: 0.25 } : {}), datum });
          const fill = holding ? theme.text : (inkOn(branch.color) ?? theme.text);
          const room = area.width - 2 * INSET;
          const at = { type: "text", x: area.x + INSET, fill } as const;
          const name = named ? texts.fit(branch.name, room, 600) : "";
          if (name !== "") canvas.draw({ ...at, text: name, y: area.y + line / 2 + baselineDrop(theme), weight: 600 });
          const amount = counted ? hierarchy.value.write(branch.total) : "";
          // Half a number is another number.
          if (amount !== "" && texts.asked(amount) && texts.width(amount) <= room) canvas.draw({ ...at, text: amount, y: area.y + line * 1.5 + baselineDrop(theme) });
        });
        return drawnFigure(area, canvas.nodes, data, [], new Map(hierarchy.legend.entries.map(({ series, label }) => [series!, label])));
      },
    };
  },
};
