/** Loads what a library publishes to draw with, for whatever draws in this process. A page loads the files itself. */

import { getRefIdentity, RuntimeError } from "@telorun/sdk";
import { readOutlines, type GeographicOutlines } from "./geographic-outlines.js";
import type { PublishedShapes } from "./geographic-shapes-controller.js";
import type { PublishedDrawing } from "./published-function-controller.js";
import { SCENE_ABI, type DrawChart, type DrawMark } from "./scene-contract.js";

/** An instance of a `MarkExport`, a `ChartExport` or a `GeographicShapes`, as `readDeclaration` leaves it in its place. */
export interface Published {
  provide(): Promise<PublishedDrawing | PublishedShapes>;
}

/** What a published instance holds. */
export interface LoadedDrawing {
  readonly value: DrawMark | DrawChart | GeographicOutlines;
  /** What a function's settings are where none is given; absent for outlines. */
  readonly defaults?: Readonly<Record<string, unknown>>;
}

export const isPublished = (value: unknown): value is Published =>
  typeof value === "object" && value !== null && getRefIdentity(value) !== undefined && typeof (value as Partial<Published>).provide === "function";

/** The drawing function itself, or the outlines read from their file. `owner` is who holds it, as a refusal names it. */
export async function loadPublished(published: Published, owner: string): Promise<LoadedDrawing> {
  const provided = await published.provide();
  if ("bytes" in provided) return { value: readOutlines(new TextDecoder().decode(provided.bytes), provided.key) };
  const { file, abi, export: name, props } = provided;
  if (abi !== SCENE_ABI) throw new RuntimeError("ERR_INVALID_VALUE", `${owner}: the drawing function '${name}' is written against '${abi}', and this one draws '${SCENE_ABI}'.`);
  const drawing = ((await import(file)) as Record<string, unknown>)[name];
  if (typeof drawing !== "function") throw new RuntimeError("ERR_INVALID_VALUE", `${owner}: the built entry of the drawing function '${name}' does not export it.`);
  return { value: drawing as DrawMark | DrawChart, defaults: settingDefaults(props) };
}

function settingDefaults(props: object): Record<string, unknown> {
  const { properties = {} } = props as { readonly properties?: Readonly<Record<string, { readonly default?: unknown }>> };
  return Object.fromEntries(Object.entries(properties).flatMap(([key, setting]) => ("default" in setting ? [[key, setting.default]] : [])));
}
