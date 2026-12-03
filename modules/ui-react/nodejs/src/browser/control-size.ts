import { createContext, useContext } from "react";
import type { Size } from "../contract/ui-react-controls.js";
import { RendererContext } from "./renderer-context.js";

/** The step of the sized element drawing here, for the controls and buttons it draws itself. */
export const StepContext = createContext<Size | null>(null);

const STEPS: readonly string[] = ["xs", "sm", "md", "lg", "xl"];

/** The step a node of the page document carries, or none: nothing a node holds takes its holder's. */
export const stepOf = (node: Readonly<Record<string, unknown>>): Size | null => (typeof node.size === "string" && STEPS.includes(node.size) ? (node.size as Size) : null);

/** The step of the part being drawn: its holder's, else the application's button step. */
export function useStep(): Size {
  const held = useContext(StepContext);
  const fallback = useContext(RendererContext).buttonSize;
  return held ?? fallback;
}

/** The step of a button outside every sized element, whatever holds the part in the tree. */
export function useButtonStep(): Size {
  return useContext(RendererContext).buttonSize;
}
