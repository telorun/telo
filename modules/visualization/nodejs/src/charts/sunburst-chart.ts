import type { ChartKind, PreparedKind } from "../chart-kind.js";
import { baselineDrop } from "../chart-frame.js";
import { askLegend, placeLegend } from "../chart-legend.js";
import { inkOn } from "../color-scale.js";
import { drawnFigure, FigureReader, inFigure } from "../figure-reader.js";
import { readHierarchy, type Branch } from "../row-hierarchy.js";
import { SceneCanvas, type DrawnDatum } from "../scene-canvas.js";
import { around, sectorPath } from "../scene-geometry.js";

const TURN = 2 * Math.PI;
/** Between two arcs, in pixels at the outer edge. */
const GAP = 1;
const MARGIN = 3;

/** A ring per level around the total, each arc over what it holds, clockwise from the top in the order of the rows. */
export const sunburstChart: ChartKind = {
  prepare(request): PreparedKind {
    const { input, texts } = request;
    const { theme } = input;
    const reader = new FigureReader(request);
    const hierarchy = readHierarchy(reader, input, "angular");
    const { legend, levels, total } = hierarchy;

    const arcs: { readonly branch: Branch; readonly from: number; readonly to: number }[] = [];
    const place = (branches: readonly Branch[], start: number): void => {
      let passed = start;
      for (const branch of branches) {
        if (branch.total === 0) continue;
        const from = passed;
        passed += branch.total;
        arcs.push({ branch, from: (from / total) * TURN, to: (passed / total) * TURN });
        place(branch.children, from);
      }
    };
    place(hierarchy.branches, 0);

    const { width, height: offered } = reader.area();
    const longest = Math.min(width, offered) / 2;
    for (const { branch, from, to } of arcs) if ((to - from) * longest >= reader.line) texts.ask(branch.name);
    const whole = total > 0 ? hierarchy.value.write(total) : "";
    texts.ask(whole, 600);
    askLegend(legend, texts);

    return {
      legend,
      tables: reader.tables([...levels, hierarchy.value]),
      draw(height) {
        const data: DrawnDatum[] = [];
        const canvas = new SceneCanvas(data);
        const { nodes: beside, rest } = placeLegend(legend, undefined, "right", reader.area(height), theme, texts);
        const center = { x: rest.x + rest.width / 2, y: rest.y + rest.height / 2 };
        const outer = Math.min(rest.width, rest.height) / 2;
        const ring = outer / (levels.length + 1);
        for (const { branch, from, to } of outer > 0 ? arcs : []) {
          const inner = ring * (branch.depth + 1);
          const edge = inner + ring - GAP;
          const middle = { angle: (from + to) / 2, radius: inner + ring / 2 };
          const anchor = around(center, middle.angle, middle.radius);
          const datum = canvas.datum({
            ...inFigure,
            series: branch.series,
            rows: branch.rows,
            anchor,
            hit: { type: "sector", center, inner, outer: inner + ring, from, to },
            along: data.length,
            fields: () => hierarchy.fieldsOf(branch),
          });
          const alone = to - from >= TURN - 1e-9;
          const half = alone ? 0 : Math.min(GAP / 2 / outer, (to - from) / 4);
          canvas.draw({ type: "path", d: sectorPath(center, inner, edge, from + half, to - half), fill: branch.color, datum });

          const length = (to - from) * middle.radius;
          if ((to - from) * longest < reader.line || branch.name === "") continue;
          const width = texts.width(branch.name);
          const along = length >= width + 2 * MARGIN && ring >= reader.line;
          if (!along && !(ring >= width + 2 * MARGIN && length >= reader.line)) continue;
          // Along the ring or across it, and never upside down.
          const degrees = (middle.angle * 360) / TURN;
          const turned = along ? (degrees > 90 && degrees < 270 ? degrees - 180 : degrees > 180 ? degrees - 360 : degrees) : degrees > 180 ? degrees - 270 : degrees - 90;
          const lean = (turned * TURN) / 360;
          const drop = baselineDrop(theme);
          canvas.draw({
            type: "text",
            text: branch.name,
            x: anchor.x - Math.sin(lean) * drop,
            y: anchor.y + Math.cos(lean) * drop,
            anchor: "middle",
            ...(Math.round(turned) === 0 ? {} : { rotate: Math.round(turned * 100) / 100 }),
            fill: inkOn(branch.color) ?? theme.text,
          });
        }
        if (whole !== "" && texts.width(whole, 600) <= 2 * ring - 2 * MARGIN) {
          canvas.draw({ type: "text", text: whole, x: center.x, y: center.y + baselineDrop(theme), anchor: "middle", weight: 600, fill: theme.text });
        }
        return drawnFigure(rest, canvas.nodes, data, beside, new Map(legend.entries.map(({ series, label }) => [series!, label])));
      },
    };
  },
};
