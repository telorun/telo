import { readOutlines, SCENE_ABI, type DrawChart, type DrawMark, type GeographicOutlines } from "@telorun/visualization";
import { use } from "react";
import { assetUrl, type RendererEnvironment } from "../renderer-context.js";
import { UiError } from "../ui-error.js";
import { fileKey, type DrawingRef, type FileRef, type OutlinesRef } from "./chart-input.js";

type Draw = DrawMark | DrawChart;
type Loaded = Draw | GeographicOutlines;

/** One promise per file, so a chart drawn again waits for nothing. */
const loading = new WeakMap<RendererEnvironment["loadModule"], Map<string, Promise<Loaded>>>();

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function loadDrawing(environment: RendererEnvironment, { module, export: name, abi }: DrawingRef): Promise<Draw> {
  if (abi !== SCENE_ABI) {
    throw new UiError("ERR_UI_COMPONENT_ABI_UNSUPPORTED", `The drawing function '${name}' is written against '${abi}', and this renderer draws '${SCENE_ABI}'.`);
  }
  let loaded: Record<string, unknown>;
  try {
    loaded = await environment.loadModule(assetUrl(environment, module));
  } catch (error) {
    throw new UiError("ERR_UI_COMPONENT_LOAD_FAILED", `The drawing function '${name}' could not be loaded: ${reasonOf(error)}`);
  }
  if (typeof loaded[name] !== "function") throw new UiError("ERR_UI_COMPONENT_EXPORT_MISSING", `The loaded module has no function exported as '${name}'.`);
  return loaded[name] as Draw;
}

async function loadOutlines(environment: RendererEnvironment, { outlines, key }: OutlinesRef): Promise<GeographicOutlines> {
  try {
    const response = await fetch(assetUrl(environment, outlines));
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    return readOutlines(await response.text(), key);
  } catch (error) {
    throw new UiError("ERR_UI_COMPONENT_LOAD_FAILED", `The outlines of a map could not be loaded: ${reasonOf(error)}`);
  }
}

/** A file being loaded, or the one loaded. One that fails is not kept, so the next chart naming it asks for it again. */
function fileOf(environment: RendererEnvironment, ref: FileRef): Promise<Loaded> {
  let held = loading.get(environment.loadModule);
  if (!held) loading.set(environment.loadModule, (held = new Map()));
  const key = `${environment.prefix} ${fileKey(ref)}${"abi" in ref ? ` ${ref.abi}` : ""}`;
  let file = held.get(key);
  if (!file) {
    held.set(key, (file = "module" in ref ? loadDrawing(environment, ref) : loadOutlines(environment, ref)));
    file.catch(() => held.delete(key));
  }
  return file;
}

/** The published functions and outlines a chart names, every one of them asked for at once. */
export const filesFor = (environment: RendererEnvironment, named: readonly FileRef[]): readonly Promise<Loaded>[] => named.map((ref) => fileOf(environment, ref));

/** Those files, loaded; the chart waits for them where it stands. */
export const useFiles = (files: readonly Promise<Loaded>[]): readonly Loaded[] => files.map((file) => use(file));
