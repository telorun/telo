import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { TooltipReading } from "./chart-reading.js";
import { Swatch } from "./chart-swatch.js";

const GAP = 12;

/** What stands at the datum read, beside it and within the chart. The words are said by the readout, so a screen reader is spared them here. */
export function ChartTooltip({ reading, x, y, room, noValue }: { reading: TooltipReading; x: number; y: number; room: { width: number; height: number }; noValue: string }): ReactNode {
  const box = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const { offsetWidth: width, offsetHeight: height } = element;
    const beside = x + GAP + width <= room.width ? x + GAP : x - GAP - width;
    element.style.left = `${Math.max(0, Math.min(room.width - width, beside))}px`;
    element.style.top = `${Math.max(0, Math.min(room.height - height, y - height / 2))}px`;
  });
  return (
    <div data-telo-part="chart-tooltip" ref={box} aria-hidden="true">
      {reading.shared.map(({ title, text }, index) => (
        <div key={index} data-telo-part="chart-tooltip-shared">
          {title !== "" && <span>{title}</span>}
          <strong>{text}</strong>
        </div>
      ))}
      {reading.entries.map(({ name, color, values }, index) => (
        <div key={index} data-telo-part="chart-tooltip-entry">
          <Swatch part="chart-tooltip-swatch" color={color} />
          <span>{name === "" ? values?.map(({ title }) => title).filter((title) => title !== "").join(", ") : name}</span>
          <strong>{values === null ? noValue : values.map(({ text }) => text).join(", ")}</strong>
        </div>
      ))}
    </div>
  );
}
