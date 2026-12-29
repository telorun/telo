import { isTextRecord, type BrowserEntryFiles, type ResourceContext } from "@telorun/sdk";
import { isPublished, readDeclaration, type Published } from "@telorun/visualization";
import { entryAssets, type AssetRef } from "./browser-entry-assets.js";
import type { AssetFile } from "./composite.js";
import type { JsonSchema } from "./model-schema.js";

/** A chart, a mark or a scale as a `chart` node carries it: every channel a binding, every text a record. */
export interface ChartPart {
  kind: string;
  [key: string]: unknown;
}

/** A published drawing function as a renderer loads it. */
export interface DrawingRef {
  module: AssetRef;
  export: string;
  abi: string;
}

/** Outlines a shape mark draws, as a renderer loads them: a GeoJSON file, and the property naming an outline in it. */
export interface OutlinesRef {
  outlines: AssetRef;
  key: string;
}

/** What a page needs of the parts it was read from: the files of the drawing functions and the outlines they name. */
export interface ChartAnswer<T> {
  part: T;
  assets: AssetFile[];
}

/**
 * Reads charts and marks held by a slot that only reads them, as a renderer is
 * sent them: what each declares, with every function and all outlines it draws
 * with as the files a page loads.
 */
export class ChartReader {
  private readonly assets: AssetFile[] = [];

  private constructor() {}

  /** What `value` declares, held at the JSON Pointer `at` of the resource `ctx` is of. */
  static async read(value: unknown, at: string, ctx: ResourceContext, owner: string): Promise<ChartAnswer<ChartPart>> {
    const reader = new ChartReader();
    return { part: (await reader.part(readDeclaration(value, at, ctx, owner))) as ChartPart, assets: reader.assets };
  }

  private async part(value: unknown): Promise<unknown> {
    if (Array.isArray(value)) return Promise.all(value.map((item) => this.part(item)));
    if (typeof value !== "object" || value === null || isTextRecord(value)) return value;
    let defaults: Record<string, unknown> | undefined;
    const members = Object.entries(value).map(async ([name, member]) => {
      // The settings of a published function are data, read by the function.
      if (name === "props") return [name, member];
      if (!isPublished(member)) return [name, await this.part(member)];
      const file = await this.published(member);
      defaults ??= file.defaults;
      return [name, file.answer];
    });
    const part = Object.fromEntries(await Promise.all(members));
    return defaults === undefined ? part : { ...part, props: { ...defaults, ...part.props } };
  }

  /** What a chart draws with, as a page loads it: a function out of its built module, or outlines as the one file they are. */
  private async published(instance: Published): Promise<{ answer: DrawingRef | OutlinesRef; defaults?: Record<string, unknown> }> {
    const provided = await instance.provide();
    if ("bytes" in provided) {
      const { digest, mediaType, bytes, key } = provided;
      const outlines = { digest, name: "outlines.geojson" };
      this.assets.push({ ...outlines, mediaType, body: bytes });
      return { answer: { outlines, key } };
    }
    const { file, siblings, digest, abi, export: name, props } = provided;
    const entry = entryAssets({ file, siblings, digest } as BrowserEntryFiles);
    this.assets.push(...entry.assets);
    const settings = Object.entries(((props as JsonSchema).properties ?? {}) as Record<string, JsonSchema>);
    return {
      answer: { module: entry.module, export: name, abi },
      defaults: Object.fromEntries(settings.flatMap(([key, setting]) => ("default" in setting ? [[key, setting.default]] : []))),
    };
  }
}
