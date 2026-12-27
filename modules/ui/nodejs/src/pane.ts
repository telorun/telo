import type { AssetFile } from "./composite.js";
import { isElement, type ElementInstance } from "./element.js";

/** What a page or a layout publishes: every file the nodes it answers
 *  can name, known at creation. Absent, it names no file. */
export interface AssetsReading {
  assets?: AssetFile[];
}

/** A `Ui.Pane`, as whoever places it holds it: an element, and nothing beside it. */
export type PaneInstance = ElementInstance;

export const isPane: (candidate: unknown) => candidate is PaneInstance = isElement;
