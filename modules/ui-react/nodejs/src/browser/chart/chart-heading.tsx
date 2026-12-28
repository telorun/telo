import { useContext, type ReactNode } from "react";
import { useClockPlace } from "../clock-site.js";
import { useButtonStep } from "../control-size.js";
import { Nodes, type SpecNode } from "../nodes.js";
import { RootsContext } from "../renderer-context.js";
import { formatTextOutcome, TextsContext, UNAVAILABLE, type WireText } from "../texts.js";
import { useTextNode } from "../value-error.js";
import type { ChartNodeSpec } from "./chart-spec.js";

type Heading = Pick<ChartNodeSpec, "title" | "description">;

/** The row above a chart, its title at the start and `children`, its buttons, at the end; the description under it. No row for a chart with neither. */
export function ChartHeading({ title, description, children }: Heading & { children?: ReactNode }): ReactNode {
  const textNode = useTextNode();
  const step = useButtonStep();
  useClockPlace([title, description]);
  return (
    <>
      {(title !== undefined || children) && (
        <div data-telo-part="chart-toolbar" data-size={step}>
          {title !== undefined && (
            <h3 data-telo-part="text" data-style="subheading">
              {textNode(title)}
            </h3>
          )}
          {children}
        </div>
      )}
      {description !== undefined && (
        <p data-telo-part="text" data-style="muted">
          {textNode(description)}
        </p>
      )}
    </>
  );
}

/** What a chart is called; undefined for one without a title, or whose title cannot be read. */
export function useChartName({ title }: Heading): string | undefined {
  const texts = useContext(TextsContext);
  const scope = useContext(RootsContext);
  const name = title === undefined ? UNAVAILABLE : formatTextOutcome(texts, title, scope);
  return name === UNAVAILABLE || name.trim() === "" ? undefined : name;
}

/**
 * What stands in the place of `chart` while its rows are read, in the room it
 * will take, so what stands below it does not move, nor counts as in view
 * before it is: the first of `children`, one for each text the chart draws
 * above itself, where those stand, and the rest where its picture will be.
 */
export function ChartPlace({ chart, children }: { chart: Heading; children: readonly SpecNode[] }): ReactNode {
  const step = useButtonStep();
  const texts = [chart.title, chart.description].filter((text) => text !== undefined).length;
  const above = children.length > texts ? children.slice(0, texts) : [];
  const titles = chart.title === undefined ? 0 : 1;
  const frame = (
    <div data-telo-part="chart-frame">
      <Nodes nodes={children.slice(above.length)} />
    </div>
  );
  if (above.length === 0) return frame;
  return (
    <div data-telo-part="chart" data-state="loading">
      {titles > 0 && (
        <div data-telo-part="chart-toolbar" data-size={step}>
          <Nodes nodes={above.slice(0, titles)} />
        </div>
      )}
      <Nodes nodes={above.slice(titles)} />
      {frame}
    </div>
  );
}

/** `label` said of the chart called `name`, which comes first. */
export const saidOf = (name: string | undefined, label: string): string => (name === undefined ? label : `${name}, ${label}`);
