/** Reads a chart, a mark or a scale as declared: whatever holds one, whoever wrote it and under whatever name of its own. */

import { canonicalTypeSchemaId, getRefIdentity, isTextRecord, RuntimeError, toPlainJson, type ResourceContext, type TextRecord } from "@telorun/sdk";
import type { Declared } from "./chart-input.js";

type Mapping = Record<string, unknown>;
type Schema = Record<string, any>;

/** A resolved `!ref`, as a slot that only reads holds one. */
interface Reference {
  readonly __ref: true;
  readonly name: string;
  readonly alias?: string;
}

/** A resource that only declares. */
export interface DeclaredPart {
  /**
   * What it declares, under the name of the kind the engine draws, whatever kind of a library's own it was
   * written as. Every part it holds is in its place; a channel is `{ expression, chain? }` or `{ value }`, a
   * text a `TextRecord`, and what draws or outlines, a `MarkExport` or `GeographicShapes`, the live instance.
   */
  declaration(): Declared;
}

export const isDeclaredPart = (value: unknown): value is DeclaredPart => typeof (value as Partial<DeclaredPart> | null)?.declaration === "function";

const isMapping = (value: unknown): value is Mapping => typeof value === "object" && value !== null && !Array.isArray(value);
const isReference = (value: unknown): value is Reference => isMapping(value) && value.__ref === true;
const isLive = (value: unknown): value is object => typeof value === "object" && value !== null && getRefIdentity(value) !== undefined;
const token = (key: string): string => key.replace(/~/g, "~0").replace(/\//g, "~1");

const OWN = "Visualization.";

class DeclarationWalk {
  constructor(
    private readonly ctx: Pick<ResourceContext, "resolveRef" | "lookupSchema">,
    /** Who holds the part, as a refusal names it. */
    private readonly owner: string,
  ) {}

  /** What the slot at `at` names, or holds written out. */
  held(value: unknown, at: string): unknown {
    if (isReference(value)) {
      const live = this.ctx.resolveRef(value, isLive, () => `${this.owner}: '${at}'`);
      return isDeclaredPart(live) ? live.declaration() : live;
    }
    if (isDeclaredPart(value)) return value.declaration();
    if (isLive(value) || !isMapping(value) || typeof value.kind !== "string") return value;
    // Only a saved document holds a part written out, its kind spelled as this module spells it.
    if (!value.kind.startsWith(OWN)) throw new RuntimeError("ERR_INVALID_VALUE", `${this.owner}: '${at}' is a '${value.kind}', written out where only a kind of the visualization module can be read. Declare it as a resource and name it with \`!ref\`.`);
    return this.part(value.kind.slice(OWN.length), value, at);
  }

  part(kind: string, fields: Readonly<Mapping>, at: string): Declared {
    const schema = this.ctx.lookupSchema(canonicalTypeSchemaId("Visualization", kind)) as Schema | undefined;
    if (!schema) throw new RuntimeError("ERR_REF_UNRESOLVED", `${this.owner}: the schema of 'Visualization.${kind}' is not known here.`);
    const part: Mapping & { kind: string } = { kind: `Visualization.${kind}` };
    for (const [name, value] of Object.entries(fields)) {
      if (name !== "kind" && name !== "metadata" && value !== null && value !== undefined) part[name] = this.member(value, schema.properties?.[name], schema, `${at}/${token(name)}`);
    }
    return part;
  }

  private member(value: unknown, written: unknown, within: Schema, at: string): unknown {
    const { schema, document } = this.followed(written, within);
    if (schema["x-telo-ref"] !== undefined) return this.held(value, at);
    if (schema["x-telo-eval"] !== undefined) return this.channel(value);
    if (schema["x-telo-fragment"] === "Text") return textRecord(value);
    if (Array.isArray(schema.anyOf) && !schema.properties) {
      // A text beside a text with its values, told apart by the values.
      const bound = isMapping(value) && "values" in value;
      const branch = schema.anyOf.map((each: unknown) => this.followed(each, document)).find((each: { schema: Schema }) => (each.schema.properties?.values !== undefined) === bound);
      return branch ? this.member(value, branch.schema, branch.document, at) : value;
    }
    if (Array.isArray(value)) return value.map((item, index) => this.member(item, schema.items, document, `${at}/${index}`));
    if (!isMapping(value) || isLive(value) || (schema.properties === undefined && !isMapping(schema.additionalProperties))) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.member(item, schema.properties?.[key] ?? schema.additionalProperties, document, `${at}/${token(key)}`)]));
  }

  /** The keywords beside a reference are the node's own, so they stand over the ones it names. */
  private followed(node: unknown, within: Schema): { schema: Schema; document: Schema } {
    let schema: Schema = isMapping(node) ? node : {};
    let document = within;
    while (typeof schema.$ref === "string") {
      const { $ref: reference, ...beside } = schema;
      const [id, pointer = ""] = (reference as string).split("#") as [string, string?];
      if (id !== "") document = this.ctx.lookupSchema(id) as Schema;
      const target = pointer.split("/").slice(1).reduce<any>((at, step) => at?.[step.replace(/~1/g, "/").replace(/~0/g, "~")], document);
      if (!isMapping(target)) throw new RuntimeError("ERR_REF_UNRESOLVED", `${this.owner}: the schema '${reference}' is not known here.`);
      schema = { ...target, ...beside };
    }
    return { schema, document };
  }

  private channel(value: unknown): unknown {
    if (!isMapping(value)) return { value: toPlainJson(value) };
    if (typeof value.expression !== "string") return "value" in value ? { value: toPlainJson(value.value) } : value;
    return { expression: value.expression, ...(value.chain === undefined ? {} : { chain: value.chain }) };
  }
}

function textRecord(value: unknown): TextRecord {
  if (isTextRecord(value)) return value;
  const { text, context = null } = isMapping(value) && "text" in value ? (value as { text: TextRecord["text"]; context?: string }) : { text: value as TextRecord["text"] };
  return { text, context, lang: "und", computed: false };
}

/** What a resource of the kind `kind` declares, whose controller received `fields`. */
export function declarationOf(kind: string, fields: Readonly<Mapping> & { readonly kind: string; readonly metadata: { readonly name: string } }, ctx: ResourceContext): Declared {
  return new DeclarationWalk(ctx, `Visualization.${kind} '${fields.metadata.name}'`).part(kind, fields, "");
}

/** What the slot at the JSON Pointer `at` of a resource holds: a chart or a mark, named or written out. */
export function readDeclaration(value: unknown, at: string, ctx: ResourceContext, owner: string): Declared {
  const held = new DeclarationWalk(ctx, owner).held(value, at);
  if (!isMapping(held) || typeof held.kind !== "string") throw new RuntimeError("ERR_REF_UNRESOLVED", `${owner}: '${at}' names no chart and no part of one.`);
  return held as unknown as Declared;
}
