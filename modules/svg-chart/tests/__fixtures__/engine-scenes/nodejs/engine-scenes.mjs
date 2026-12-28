import { readFile } from "node:fs/promises";
import { drawSvg } from "@telorun/svg-chart";
import { chartTheme, chartWords, prepareChart } from "@telorun/visualization";

const read = async (name) => JSON.parse(await readFile(new URL(`../../../../../visualization/conformance/${name}.json`, import.meta.url), "utf8"));

/** A vector drawn by the engine alone, in the theme and the words `SvgChart.Render` draws with, and the rows it draws. */
export const Vector = {
  create: async () => ({
    async invoke({ file, id }) {
      const defaults = await read("defaults");
      const { input } = (await read(file)).find((vector) => vector.id === id);
      const { fontSize, palette } = defaults.theme;
      const chart = prepareChart({ ...defaults, ...input, theme: chartTheme({ fontSize, palette }), words: chartWords("en") });
      const { svg } = await drawSvg(chart, { fontSize });
      return { rows: input.rows, overlaid: input.overlays?.[0].rows ?? [], svg };
    },
  }),
};
