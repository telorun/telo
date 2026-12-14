/**
 * Which boundary shapes a CEL key's verdict must be split on.
 *
 * A key answers each varying named shape it does not hold — a boundary — with
 * the class its witness takes. The verdict holds for every other class of that
 * shape wherever the check read nothing that differs between them: a shape is
 * discriminating when its classes differ in the own type of a node the
 * engine's `schemaDependencies` lists, when its presence differs and a
 * reference to it was read, or when the analyzer read it whole.
 */

import { schemaOwnTypesAgree, type SchemaDependency, type SchemaTypeResolver } from "@telorun/cel";
import { celTypeOfValueType, parseCanonicalTypeSchemaId, valueTypeOf } from "@telorun/sdk";
import { handedShapeNodeOf, type HandedShapeNode } from "./cel-schema-resolver.js";
import { FALSE } from "./presence-condition.js";
import { nodeAtPointer, type NamedShapeReader, type ShapeClass, type ShapeInstance } from "./named-shape-reader.js";
import { schemaReferenceParts } from "./schema-reference.js";

type Schema = Record<string, any>;

/** A value type is its CEL type by name; a reference is compared by its text. */
export const OWN_TYPE_RESOLVER: SchemaTypeResolver = ({ node }) => {
  const entry = valueTypeOf(node as Schema);
  return entry ? { name: celTypeOfValueType(entry) } : undefined;
};

export class BoundarySplit {
  private readonly order: string[] = [];
  private readonly marked = new Set<string>();
  private readonly judged = new Map<string, boolean>();
  private readonly canonical = new WeakMap<ShapeClass, Schema>();

  constructor(
    private readonly reader: NamedShapeReader,
    private readonly instanceOf: (id: string) => ShapeInstance,
    private readonly isBoundary: (id: string) => boolean,
  ) {}

  /** The analyzer read `id` whole. */
  readWhole(id: string): void {
    this.mark(id);
  }

  /** A check read these nodes. */
  read(dependencies: readonly SchemaDependency[]): void {
    for (const { document, pointer, literal } of dependencies) {
      const node = nodeAtPointer(document, pointer);
      const ref = node && typeof node === "object" ? (node as Schema).$ref : undefined;
      if (typeof ref === "string") {
        const shape = schemaReferenceParts(ref).shape;
        if (shape !== undefined && parseCanonicalTypeSchemaId(shape) && this.isBoundary(shape) && this.mayBeAbsent(shape)) {
          this.mark(shape);
        }
      }
      const handed = handedShapeNodeOf(document as object);
      if (!handed || !this.isBoundary(handed.id) || this.marked.has(handed.id)) continue;
      const at = this.pointerIn(handed, pointer);
      if (at !== undefined && this.differsAt(handed, at, literal === true)) this.mark(handed.id);
    }
  }

  /** The discriminating shapes, in the order first read. */
  discriminating(): readonly string[] {
    return this.order;
  }

  private mark(id: string): void {
    if (this.marked.has(id)) return;
    this.marked.add(id);
    this.order.push(id);
  }

  /** The pointer within the shape a dependency names, or undefined for a node
   *  written beside the reference. */
  private pointerIn(handed: HandedShapeNode, pointer: string): string | undefined {
    if (handed.under === undefined) return handed.pointer + pointer;
    if (pointer !== handed.under && !pointer.startsWith(`${handed.under}/`)) return undefined;
    return handed.pointer + pointer.slice(handed.under.length);
  }

  private mayBeAbsent(id: string): boolean {
    const classes = this.reader.classesIn(this.instanceOf(id), id);
    const { space, universe } = this.reader.source;
    const present = space.some(classes.map((each) => each.condition));
    return space.and(universe, space.not(present)) !== FALSE;
  }

  /** Whether the classes of the shape — its absence included — differ in the
   *  own type of the node at `pointer`, read for its values where `literal`. */
  private differsAt(handed: HandedShapeNode, pointer: string, literal: boolean): boolean {
    const key = JSON.stringify([handed.id, pointer, literal]);
    const known = this.judged.get(key);
    if (known !== undefined) return known;
    const classes = this.reader.classesIn(this.instanceOf(handed.id), handed.id);
    const documents = classes.map((each) => {
      let read = this.canonical.get(each);
      if (!read) this.canonical.set(each, (read = handed.canonical(each.schema)));
      return read;
    });
    let differs = false;
    if (documents.length > 0 && this.mayBeAbsent(handed.id)) differs = nodeAtPointer(documents[0], pointer) !== undefined;
    for (let index = 1; !differs && index < documents.length; index++) {
      differs = !schemaOwnTypesAgree({ node: documents[0]! }, { node: documents[index]! }, { pointer, ...(literal ? { literal } : {}) }, {
        resolveSchemaType: OWN_TYPE_RESOLVER,
      });
    }
    this.judged.set(key, differs);
    return differs;
  }
}
