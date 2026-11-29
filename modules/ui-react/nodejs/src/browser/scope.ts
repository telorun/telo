/** The roots in scope at a place of a page, by name. */
export type Roots = Readonly<Record<string, unknown>>;

/** A held document, as the place failures are reported against: where each of its expressions was written. */
export interface DocumentRef {
  /** Where each expression of the document is written, asked once on the document's first failure. */
  locate(): Promise<ExpressionLocation[]>;
}

/** Where one expression of a document is written. */
export interface ExpressionLocation {
  expression: string;
  location: { module: string; file: string; line: number; column: number };
}

/** What a scope carries beside its roots: the schema each root was typed from and the document it is drawn from. */
interface ScopeMeta {
  schemas: Readonly<Record<string, unknown>>;
  document?: DocumentRef;
}

const META = Symbol.for("telo.ui.scope");

const EMPTY: ScopeMeta = { schemas: {} };

/** The schemas and document a scope carries. */
export function metaOf(roots: Roots): ScopeMeta {
  return (roots as { [META]?: ScopeMeta })[META] ?? EMPTY;
}

/** The roots a document is drawn over: `values`, typed by `schemas` where a root's schema is known. */
export function documentRoots(document: DocumentRef | undefined, values: Record<string, unknown>, schemas: Record<string, unknown> = {}): Roots {
  return { ...values, [META]: { schemas, ...(document === undefined ? {} : { document }) } } as Roots;
}

/**
 * `parent` with `values` laid over it. A root given here is typed by the schema
 * given for it, never by the one it shadows; the document is the parent's.
 */
export function extendRoots(parent: Roots, values: Record<string, unknown>, schemas: Record<string, unknown | undefined> = {}): Roots {
  const meta = metaOf(parent);
  const kept: Record<string, unknown> = { ...meta.schemas };
  for (const name of Object.keys(values)) delete kept[name];
  for (const [name, schema] of Object.entries(schemas)) if (schema !== undefined) kept[name] = schema;
  return { ...parent, ...values, [META]: { schemas: kept, ...(meta.document === undefined ? {} : { document: meta.document }) } } as Roots;
}

/** `parent`'s values without the named roots, still typed and attributed as `parent` is. */
export function withoutRoots(parent: Roots, names: string[]): Roots {
  const meta = metaOf(parent);
  const values = { ...parent } as Record<string, unknown>;
  const schemas = { ...meta.schemas };
  for (const name of names) {
    delete values[name];
    delete schemas[name];
  }
  return { ...values, [META]: { schemas, ...(meta.document === undefined ? {} : { document: meta.document }) } } as Roots;
}

/** Only `values`, typed by `schemas`, drawn from the same document as `parent`: what a tree over an answer reads. */
export function ownRoots(parent: Roots, values: Record<string, unknown>, schemas: Record<string, unknown | undefined> = {}): Roots {
  const typed: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(schemas)) if (schema !== undefined) typed[name] = schema;
  return documentRoots(metaOf(parent).document, values, typed);
}
