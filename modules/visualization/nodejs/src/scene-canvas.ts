/** Collects what marks draw: nodes for the renderer, and a datum for each thing a viewer can point at. */

import type { SceneNode } from "./scene-contract.js";
import { rounded, type HitArea, type Point } from "./scene-geometry.js";
import type { DrawnField } from "./value-field.js";

export interface DrawnDatum {
  readonly layer: number;
  readonly overlay: number | null;
  readonly panel: number;
  readonly series: string;
  /** The rows of its entry it stands for. */
  readonly rows: readonly number[];
  readonly anchor: Point;
  /** None where a line or an area is read along its axis rather than pointed at. */
  readonly hit: HitArea | undefined;
  /** Its place along the axis its layer is read along. */
  readonly along: number;
  readonly fields: () => readonly DrawnField[];
}

export class SceneCanvas {
  readonly nodes: SceneNode[] = [];

  constructor(private readonly data: DrawnDatum[]) {}

  /** Keeps a datum and answers its index, which its node carries. */
  datum(datum: DrawnDatum): number {
    return this.data.push(datum) - 1;
  }

  /** Keeps a node, every length of it a hundredth of a pixel at most. */
  draw(node: SceneNode): void {
    if (node.type === "text") this.nodes.push({ ...node, x: rounded(node.x), y: rounded(node.y) });
    else if (node.type === "group") {
      const { x, y, clip } = node;
      this.nodes.push({
        ...node,
        ...(x === undefined ? {} : { x: rounded(x) }),
        ...(y === undefined ? {} : { y: rounded(y) }),
        ...(clip === undefined ? {} : { clip: { x: rounded(clip.x), y: rounded(clip.y), width: rounded(clip.width), height: rounded(clip.height) } }),
      });
    } else this.nodes.push(node);
  }
}
