import type { ChartScene } from "@telorun/visualization";
import { amountOf, valueAt } from "./chart-selection.js";

/** Whether the scene lies along time from left to right. */
export function onTimeAxis(scene: ChartScene): boolean {
  if (scene.panels.length === 0) return false;
  const value = valueAt(scene, 0, "x", Number.NEGATIVE_INFINITY);
  return typeof value === "string" && amountOf(value) !== undefined;
}

export interface Hovered {
  /** The chart the pointer or the keyboard is on. */
  by: object;
  instant: string;
}

/** The one instant read on this page's time charts: each marks it, whichever of them it is read on. */
class HoveredInstant {
  private held: Hovered | null = null;
  private readonly listeners = new Set<() => void>();

  readonly current = (): Hovered | null => this.held;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  read(by: object, instant: string | null): void {
    if (instant === null ? this.held?.by !== by : this.held?.by === by && this.held.instant === instant) return;
    this.held = instant === null ? null : { by, instant };
    for (const listener of this.listeners) listener();
  }
}

export const hoveredInstant = new HoveredInstant();
