import { describe, expect, it } from "vitest";
import { fileName } from "../src/browser/chart/chart-download.js";
import { sceneFile } from "../src/browser/chart/scene-markup.js";

describe("the files of a chart", () => {
  it("are called what the chart is, without what a file name cannot hold", () => {
    expect(["Revenue / region: 2026?", "Przychód", "..", " ", undefined].map(fileName)).toEqual(["Revenue region 2026", "Przychód", "chart", "chart", "chart"]);
  });

  it("hold the title as the picture's own", () => {
    const file = (title?: string) => sceneFile({ width: 10, height: 10, children: [] }, { title, fontSize: 12, surface: "#ffffff", fontFamily: "Inter" });
    expect(file("Profit & loss")).toContain('font-family="Inter"><title>Profit &#38; loss</title><rect');
    expect(file()).not.toContain("<title>");
  });
});
