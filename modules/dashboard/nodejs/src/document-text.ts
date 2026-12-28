import { isCelRecord, type DeclarationTag } from "@telorun/sdk";
import { stringify, type ScalarTag } from "yaml";

/** A mapping as the runtime reads one of a text: plain data, a value behind a tag a `DeclarationTag`. */
export type DocumentValue = Readonly<Record<string, unknown>>;

/** A value written behind a tag; an expression, or a `!ref` a copy of a declared dashboard keeps where its catalog has no key. */
export const isTagged = (value: unknown): value is DeclarationTag => (value as { __tagged?: unknown } | null | undefined)?.__tagged === true;

export const tagged = (engine: string, source: string): DeclarationTag => ({ __tagged: true, engine, source });

/** Plain data to look into: a duration, an expression or another typed value is one value, whatever object holds it. */
export const isMapping = (value: unknown): value is Record<string, unknown> => isCelRecord(value) && !isTagged(value);

const TAGS: ScalarTag[] = ["cel", "interpolate", "literal", "ref"].map((engine) => ({
  tag: `!${engine}`,
  resolve: (source) => source,
  identify: (value) => isTagged(value) && value.engine === engine,
  stringify: (item) => JSON.stringify((item.value as DeclarationTag).source),
}));

const WRITTEN = { customTags: TAGS, aliasDuplicateObjects: false, lineWidth: 0 } as const;

/** A document as its author would lay it out. */
export const writeDocumentText = (value: DocumentValue): string => stringify(value, WRITTEN);

/** A document for the runtime alone, without the room its layout takes; only a text of many lines or quotes is longer so. */
export const writeCompactText = (value: DocumentValue): string => stringify(value, { ...WRITTEN, collectionStyle: "flow", flowCollectionPadding: false });
