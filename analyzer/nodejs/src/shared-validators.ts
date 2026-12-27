/**
 * The compiled validators the registries of one run share: libraries judged
 * each on a registry of its own hold mostly the same kinds, and compiling
 * their schemas again per registry is most of what judging a small library
 * costs.
 *
 * A validator is shared by CONTENT — the schema's text and the text of every
 * document its references reach, by id — so a schema one registry resolves
 * otherwise is another validator. It is compiled on an instance of this
 * cache's, never a registry's, so no registry outlives its library's verdict.
 * The cache lives as long as whoever runs the registries holds it.
 *
 * Browser-safe.
 */
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import { MANIFEST_SCHEMA_URI } from "./manifest-schemas.js";
import { isCarveToken, SCHEMA_CARVE_KEYWORD } from "./schema-carve.js";
import { createAjv, isValidationOverflow, schemaPatternRefusalIn, type SchemaAjv } from "./schema-validation.js";
import { countValidatorCompile } from "./validator-cache.js";

export type SharedValidator = ReturnType<SchemaAjv["compile"]>;

/** An instance validators are compiled on, with the document it holds under
 *  each id, by content. */
interface Host {
  readonly ajv: SchemaAjv;
  readonly held: Map<string, number>;
}

/** What a compile reads of a document: its content, and the ids it references. */
interface DocumentContent {
  readonly content: number;
  readonly references: ReadonlySet<string>;
}

export class SharedValidators {
  /** Each distinct document text's number. */
  private readonly texts = new Map<string, number>();
  private readonly documents = new WeakMap<object, DocumentContent | null>();
  /** By content key; `null` for a schema that does not compile. */
  private readonly validators = new Map<string, SharedValidator | null>();
  private readonly hosts: Host[] = [];

  /**
   * The one validator of `schema` for every asker whose references resolve to
   * the same documents, `documentAt` answering the document this asker holds
   * under an id; given `as`, the schema is compiled as the document of that id.
   * Undefined for a schema that is not shared — one that does not compile, whose
   * error the asker's own compile raises, or whose meaning its content does not
   * decide — which the asker compiles itself.
   */
  validatorFor(
    schema: object,
    documentAt: (id: string) => object | undefined,
    as?: string,
  ): SharedValidator | undefined {
    const root = this.contentOf(schema);
    if (!root) return undefined;
    const reached = new Map<string, { document: object; content: number }>();
    if (as !== undefined) reached.set(as, { document: schema, content: root.content });
    const pending = [...root.references];
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (reached.has(id)) continue;
      const document = documentAt(id);
      const read = document && this.contentOf(document);
      if (!read) return undefined;
      reached.set(id, { document, content: read.content });
      pending.push(...read.references);
    }
    const key = JSON.stringify([root.content, as ?? null, [...reached].map(([id, { content }]) => `${id} ${content}`).sort()]);
    let validator = this.validators.get(key);
    if (validator === undefined) {
      validator = this.compile(schema, reached, as);
      this.validators.set(key, validator);
    }
    return validator ?? undefined;
  }

  private compile(
    schema: object,
    reached: ReadonlyMap<string, { document: object; content: number }>,
    as: string | undefined,
  ): SharedValidator | null {
    let host = this.hosts.find(({ held }) => [...reached].every(([id, { content }]) => (held.get(id) ?? content) === content));
    if (!host) this.hosts.push((host = { ajv: createAjv("analysis"), held: new Map() }));
    try {
      if (schemaPatternRefusalIn(schema)) return null;
      for (const [id, { document, content }] of reached) {
        if (host.held.has(id)) continue;
        host.ajv.addSchema(document, id, undefined, false);
        host.held.set(id, content);
      }
      countValidatorCompile();
      if (as === undefined) return host.ajv.compile(schema);
      return host.ajv.validateSchema(schema) ? (host.ajv.getSchema(as) ?? null) : null;
    } catch {
      // The asker compiles it too and raises the error; what a failed compile
      // left on the instance answers nothing further.
      this.hosts.splice(this.hosts.indexOf(host), 1);
      return null;
    }
  }

  /** What `document`'s content is, or null when its content does not decide
   *  what it compiles to: it holds a value JSON does not, an id of its own, a
   *  reference to anything but a named shape, a kind or a shared fragment, or
   *  a carve, recognised by identity — or it nests past reading. */
  private contentOf(document: object): DocumentContent | null {
    const known = this.documents.get(document);
    if (known !== undefined) return known;
    let read: DocumentContent | null = null;
    try {
      const references = new Set<string>();
      if (decidedByContent(document, references)) {
        const text = JSON.stringify(document);
        let content = this.texts.get(text);
        if (content === undefined) this.texts.set(text, (content = this.texts.size));
        read = { content, references };
      }
    } catch (error) {
      // A schema nesting past the engine's stack is the asker's to refuse.
      if (!isValidationOverflow(error)) throw error;
    }
    this.documents.set(document, read);
    return read;
  }
}

/** Whether `value`'s JSON text decides what compiling it reads, each id it
 *  references added to `references`. */
function decidedByContent(value: unknown, references: Set<string>): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || isCarveToken(value)) return false;
  if (Array.isArray(value)) return value.every((item) => decidedByContent(item, references));
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.entries(value).every(([key, member]) => {
    if (key === SCHEMA_CARVE_KEYWORD || (key === "$id" && typeof member === "string")) return false;
    if (key === "$ref" && typeof member === "string" && !member.startsWith("#")) {
      const id = member.split("#", 1)[0]!;
      // The fragments' document is one constant every instance holds.
      if (id !== MANIFEST_SCHEMA_URI) {
        if (!parseCanonicalTypeSchemaId(id)) return false;
        references.add(id);
      }
    }
    return decidedByContent(member, references);
  });
}
