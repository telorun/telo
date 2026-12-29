import type { ReactNode } from "react";
import { fillAttribute, styleAttribute } from "../bindings.js";
import { Loading } from "../nodes.js";
import { ChartHeading } from "./chart-heading.js";
import type { ChartNodeSpec } from "./chart-spec.js";

/** A chart waiting for the engine, or for the files it names: its texts, over the room it will take. */
export function ChartWaiting({ node }: { node: ChartNodeSpec }): ReactNode {
  return (
    <div data-telo-part="chart" data-state="loading" data-fill={fillAttribute(node)} data-style={styleAttribute(node.style)}>
      <ChartHeading title={node.title} description={node.description} />
      <div data-telo-part="chart-frame">
        <Loading />
      </div>
    </div>
  );
}
