import { concretePathOf } from "@telorun/sdk";
import { expansionTagOf, isExpansionSentinel } from "@telorun/templating";
import type { ParseError } from "./loaded-types.js";
import { builtinSchemaPositions } from "./manifest-schemas.js";
import { inputEntryOwnValues } from "./own-value-positions.js";
import type { DocumentPosition } from "./position-metadata.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededMessage, VALUE_DEPTH_EXCEEDED } from "./schema-validation.js";
import {
  heldLevel,
  heldValues,
  landingOptions,
  optionLevel,
  pastValueDepth,
  schemaNestsPastValueDepth,
  type WrittenLevel,
} from "./value-depth.js";

/**
 * `SCHEMA_NESTING_EXCEEDED` at each position of a document of a built-in kind
 * that holds a JSON Schema nested past the depth a validation follows, counted
 * from the document's root (`value-depth.ts`). The positions are the ones the
 * built-in entries declare (`builtinSchemaPositions`), a value inside one that is
 * validated on its own (an input's `default:`) counted as one leaf. The position
 * is read as the empty schema and the rest of the document kept, so no reader
 * recurses over it and the module still identifies itself. A shape of a module's
 * own kind is `shape-schema-depth-refusal.ts`'s: its kind is unknown here.
 *
 * Twin: `analyzer/rust/src/document_schema_depth_refusal.rs`.
 */
export function documentSchemaDepthRefusals(
  manifests: Array<unknown>,
  positions: readonly DocumentPosition[],
): ParseError[] {
  const errors: ParseError[] = [];
  manifests.forEach((manifest, documentIndex) => {
    const written = writtenDocuments(manifest);
    if (written.pastDepth) {
      const line = positions[documentIndex]?.sourceLine;
      errors.push({
        documentIndex,
        code: SCHEMA_NESTING_EXCEEDED,
        message: schemaNestingExceededMessage(written.label, "the document", VALUE_DEPTH_EXCEEDED),
        ...(line !== undefined ? { range: { start: { line, character: 0 }, end: { line, character: 0 } } } : {}),
      });
      manifests[documentIndex] = null;
      return;
    }
    const deep = written.documents.flatMap((document) =>
      deepSchemasOf(document, builtinSchemaPositions(document.kind)).map((keys) => ({ document, keys })),
    );
    if (deep.length === 0) return;
    errors.push(
      ...deep.map(({ document, keys }) => deepSchemaError(documentIndex, documentLabel(document), keys, positions[documentIndex])),
    );
    manifests[documentIndex] = withEmptySchemas(manifest, deep.map(({ keys }) => keys));
  });
  return errors;
}

type Keys = readonly (string | number)[];
type Mapping = Record<string, unknown>;

/** The refusal of the schema at `keys` of the document at `documentIndex`. */
export function deepSchemaError(
  documentIndex: number,
  label: string,
  keys: Keys,
  position: DocumentPosition | undefined,
): ParseError {
  const path = concretePathOf(keys);
  const range = position?.positionIndex.get(path);
  return {
    documentIndex,
    code: SCHEMA_NESTING_EXCEEDED,
    message: schemaNestingExceededMessage(label, `'${path}'`, VALUE_DEPTH_EXCEEDED),
    path,
    ...(range ? { range } : {}),
  };
}

/** One document a written one may be: itself, or an option of the expansion tag
 *  it stands behind, at `keys` and `level` of it. */
export interface WrittenDocument {
  readonly value: Mapping;
  readonly kind: string;
  /** Its name — the tag's `metadata.name` for an option. */
  readonly name: string | undefined;
  readonly keys: Keys;
  readonly level: WrittenLevel;
}

const documentLabel = ({ kind, name }: WrittenDocument): string => (name === undefined ? kind : `${kind}/${name}`);

/** Every document `manifest` may be whose kind is written as text, or — when its
 *  own tags nest past the limit — the label of the whole. */
export function writtenDocuments(
  manifest: unknown,
): { readonly documents: readonly WrittenDocument[]; readonly pastDepth: false } | { readonly label: string; readonly pastDepth: true } {
  const documents: WrittenDocument[] = [];
  const tagName = isExpansionSentinel(manifest) ? nameOf(manifest) : undefined;
  const pending: [unknown, Keys, WrittenLevel][] = [[manifest, [], { landed: 1, written: 0 }]];
  while (pending.length > 0) {
    const [value, keys, level] = pending.pop()!;
    if (isExpansionSentinel(value)) {
      if (pastValueDepth(level)) {
        const tag = `!${expansionTagOf(manifest)}`;
        return { label: tagName === undefined ? tag : `${tag}/${tagName}`, pastDepth: true };
      }
      for (const option of landingOptions(value).reverse()) {
        pending.push([option.value, [...keys, ...option.keys], optionLevel(level, option)]);
      }
    } else if (isMapping(value) && typeof value.kind === "string") {
      documents.push({ value, kind: value.kind, name: level.written > 0 ? tagName : nameOf(value), keys, level });
    }
  }
  return { documents, pastDepth: false };
}

function nameOf(document: Mapping): string | undefined {
  const name = isMapping(document.metadata) ? document.metadata.name : undefined;
  return typeof name === "string" ? name : undefined;
}

/**
 * The keys, in the written document, of every place one of `patterns` names in
 * `document` (`[*]` any list index, `*` any key of a map) that holds a schema
 * nested past the limit, sorted by path. An expansion tag above a place is
 * stepped through, each option read as what it would leave there; one whose
 * tags nest past the limit is itself the place.
 */
export function deepSchemasOf(document: WrittenDocument, patterns: readonly (readonly string[])[]): Keys[] {
  const deep = new Map<string, Keys>();
  for (const pattern of patterns) {
    const ownValues = inputEntryOwnValues(document.kind, pattern);
    const pending: { value: unknown; keys: Keys; level: WrittenLevel; at: number; tag?: Keys }[] = [
      { value: document.value, keys: document.keys, level: document.level, at: 0 },
    ];
    while (pending.length > 0) {
      const { value, keys, level, at, tag } = pending.pop()!;
      if (at === pattern.length) {
        if (schemaNestsPastValueDepth(value, level, ownValues)) deep.set(concretePathOf(keys), keys);
        continue;
      }
      if (isExpansionSentinel(value)) {
        const outermost = tag ?? keys;
        if (pastValueDepth(level)) {
          deep.set(concretePathOf(outermost), outermost);
          continue;
        }
        for (const option of landingOptions(value)) {
          pending.push({ value: option.value, keys: [...keys, ...option.keys], level: optionLevel(level, option), at, tag: outermost });
        }
        continue;
      }
      if (!value || typeof value !== "object") continue;
      const segment = pattern[at]!;
      if (Array.isArray(value) !== (segment === "[*]")) continue;
      for (const item of heldValues(value)) {
        if (segment !== "[*]" && segment !== "*" && item.keys[0] !== segment) continue;
        pending.push({ value: item.value, keys: [...keys, ...item.keys], level: heldLevel(level, item), at: at + 1, ...(tag ? { tag } : {}) });
      }
    }
  }
  return [...deep.keys()].sort().map((path) => deep.get(path)!);
}

/** `manifest` with the empty schema at each of `places`, every container on the
 *  way to one new. */
export function withEmptySchemas<T>(manifest: T, places: readonly Keys[]): T {
  return places.reduce((document, keys) => {
    const copy = shallowCopy(document);
    let holder = copy as Record<string | number, unknown>;
    keys.forEach((key, index) => {
      holder[key] = index === keys.length - 1 ? {} : shallowCopy(holder[key]);
      holder = holder[key] as Record<string | number, unknown>;
    });
    return copy;
  }, manifest);
}

const shallowCopy = <T>(value: T): T => (Array.isArray(value) ? [...value] : { ...value }) as T;

const isMapping = (value: unknown): value is Mapping => !!value && typeof value === "object" && !Array.isArray(value);
