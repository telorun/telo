import { lazy, Suspense, type ReactNode } from "react";
import type { ChartNodeSpec } from "./chart-spec.js";
import { ChartWaiting } from "./chart-waiting.js";

// The layout engine and what draws with it are a chunk of their own, fetched when the first chart is drawn.
const ChartView = lazy(() => import("./chart-view.js"));

/** A `chart` node, waiting for the engine. */
export function ChartNode({ node }: { node: ChartNodeSpec }): ReactNode {
  return (
    <Suspense fallback={<ChartWaiting node={node} />}>
      <ChartView node={node} />
    </Suspense>
  );
}
