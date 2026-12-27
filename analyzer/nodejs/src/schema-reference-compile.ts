/**
 * Compiles what a schema's references name before the schema itself, on every validator
 * the configuration factory builds (`createAjv`).
 *
 * AJV compiles a reference's target inside the compile that meets it, one native call
 * chain per link, so a few hundred links exhaust the engine's stack. Here the references
 * are walked on the heap in the order AJV meets them, depth first, and each target is
 * compiled once everything it refers to is: no compile nests in another. A target is
 * entered in its root's reference table before anything beneath it compiles, so a
 * reference back to it links through AJV's by-name wrapper, as AJV links one to a schema
 * it is still compiling. The code generated for each schema is AJV's own.
 *
 * AJV's resolver computes each target. It follows a chain of nodes holding only `$ref`
 * by recursion, so such a chain is stepped here to its last link, which it then resolves.
 *
 * Errors are AJV's, and the first ends the walk: each schema still open raises it at the
 * reference it waits at, unless one of its own stands before that. Nothing the walk
 * compiled or entered is kept, so a later compile meets the same error. A reference
 * naming nothing, and a chain of bare links closing on itself, are left out of the table
 * for AJV to refuse and to overflow on.
 *
 * DEPENDS ON ajv 8.20.0's INTERNALS: the per-root table `SchemaEnv.refs`, `_compilations`,
 * `_compileSchemaEnv`, `compileSchema`, `resolveSchema`, and the wrapper `$ref` emits for
 * an entry with no `validate`. `tests/schema-reference-compile.test.ts` fails when an
 * upgrade drops one.
 *
 * Browser-safe.
 */

import { X_TELO_TYPE } from "@telorun/sdk";
import type { AnySchema } from "ajv";
import type { SchemaEnv } from "ajv/dist/compile/index.js";
import * as AjvCompile from "ajv/dist/compile/index.js";
import * as AjvResolve from "ajv/dist/compile/resolve.js";
import * as AjvUtil from "ajv/dist/compile/util.js";
import type { SchemaAjv } from "./schema-validation.js";
import { boundValueType, type TeloKeywordOptions } from "./value-type-keyword.js";

const { compileSchema, resolveSchema, SchemaEnv: Env } = ((AjvCompile as any).default ?? AjvCompile) as typeof AjvCompile;
const { _getFullPath, getFullPath, inlineRef, normalizeId, resolveUrl } = ((AjvResolve as any).default ??
  AjvResolve) as typeof AjvResolve;
const { schemaHasRules, schemaHasRulesButRef, unescapeFragment } = ((AjvUtil as any).default ?? AjvUtil) as typeof AjvUtil;

/** Folded into the kernel's validator cache key. Bump it with any change to which targets
 *  are linked or how: a validator compiled before the change is otherwise served from disk
 *  unchanged. */
export const SCHEMA_REFERENCE_COMPILE_VERSION = 1;

type AjvCore = ThisParameterType<typeof compileSchema>;

/** What this file reads of an AJV instance, its private members included. */
interface Ajv {
  readonly opts: AjvCore["opts"];
  readonly RULES: AjvCore["RULES"];
  readonly refs: Record<string, SchemaEnv | string | undefined>;
  readonly schemas: Record<string, SchemaEnv | string | undefined>;
  readonly _compilations: Set<SchemaEnv>;
  _compileSchemaEnv(env: SchemaEnv): unknown;
}

type SchemaObject = Record<string, any>;

const isObject = (value: unknown): value is SchemaObject => !!value && typeof value === "object" && !Array.isArray(value);

/** Compiles every reference target ahead of the schema reaching it, on `ajv`, whose Telo
 *  keywords were registered with `options`. */
export function registerReferenceCompile(ajv: SchemaAjv, options: TeloKeywordOptions = {}): void {
  const instance = ajv as Ajv;
  const prototype = Object.getPrototypeOf(ajv) as Pick<Ajv, "_compileSchemaEnv"> & { getSchema(key: string): unknown };
  // The one door of `compile` and `getSchema` to a compile. A meta-schema is AJV's own.
  instance._compileSchemaEnv = (env) => {
    if (env.meta) return prototype._compileSchemaEnv.call(ajv, env);
    new ReferenceCompile(instance, options).run(env);
    return env.validate;
  };
  ajv.getSchema = (key: string) => {
    resolveKey(instance, options, key);
    return prototype.getSchema.call(ajv, key);
  };
}

/** Holds under `key` the node it names, as `getSchema` does itself, the documents on
 *  the way compiled first. */
function resolveKey(ajv: Ajv, options: TeloKeywordOptions, key: string): void {
  let entry: SchemaEnv | string | undefined = key;
  while (typeof entry === "string") {
    key = entry;
    entry = ajv.schemas[normalizeId(key)] || ajv.refs[normalizeId(key)];
  }
  if (entry) return;
  const resolver = new ReferenceResolver(ajv);
  const resolution = resolver.of(new Env({ schema: {}, schemaId: ajv.opts.schemaId }), key);
  for (;;) {
    const { needs, target } = resolver.advance(resolution, () => undefined);
    if (!needs) {
      if (target) ajv.refs[key] = target;
      return;
    }
    // With the instance's own options even where it is a meta-schema, as AJV's resolver does.
    new ReferenceCompile(ajv, options).run(needs);
  }
}

/** The subschemas AJV compiles under each keyword, in its order. */
const SUBSCHEMAS: Record<
  string,
  (schema: SchemaObject, rules: AjvCore["RULES"], options: TeloKeywordOptions) => unknown[]
> = {
  not: (schema) => [schema.not],
  // Skipped whole when a branch accepts everything.
  anyOf: (schema, rules) =>
    listed(schema.anyOf).every((branch) => applies(branch, rules)) ? listed(schema.anyOf) : [],
  oneOf: (schema) => listed(schema.oneOf),
  allOf: (schema) => listed(schema.allOf),
  if: (schema, rules) =>
    applies(schema.then, rules) || applies(schema.else, rules) ? [schema.if, schema.then, schema.else] : [],
  items: (schema) => (Array.isArray(schema.items) ? schema.items : [schema.items]),
  additionalItems: (schema) => (Array.isArray(schema.items) ? [schema.additionalItems] : []),
  contains: (schema) => [schema.contains],
  propertyNames: (schema) => [schema.propertyNames],
  additionalProperties: (schema) => [schema.additionalProperties],
  dependencies: (schema) => named(schema.dependencies),
  properties: (schema) => named(schema.properties),
  patternProperties: (schema) => named(schema.patternProperties),
  [X_TELO_TYPE]: (schema, _rules, options) =>
    boundValueType(schema[X_TELO_TYPE], options)?.members.map(({ argument }) => argument) ?? [],
};

/** Whether AJV generates code for `schema`: `true`, `{}` and one of annotations alone
 *  accept everything. */
const applies = (schema: unknown, rules: AjvCore["RULES"]): boolean =>
  schema !== undefined && schemaHasRules(schema as AnySchema, rules.all);
const listed = (schemas: unknown): unknown[] => (Array.isArray(schemas) ? schemas : []);
const named = (schemas: unknown): unknown[] =>
  isObject(schemas) ? Object.keys(schemas).flatMap((name) => (name === "__proto__" ? [] : [schemas[name]])) : [];

/** A reference a schema writes: the url AJV resolves it to, and the base it is read from. */
interface WrittenReference {
  readonly url: string;
  readonly baseId: string;
}

/** The keywords holding a reference or a subschema, in the order an instance runs them. */
const keywordOrders = new WeakMap<object, string[]>();
function keywordOrder({ RULES }: Ajv): string[] {
  let order = keywordOrders.get(RULES);
  if (!order) {
    order = [...RULES.rules, RULES.post]
      .flatMap((group) => group.rules.map((rule) => rule.keyword))
      .filter((keyword) => keyword === "$ref" || Object.hasOwn(SUBSCHEMAS, keyword));
    keywordOrders.set(RULES, order);
  }
  return order;
}

/** `ref` read from `baseId`, or undefined for a text no url is read from: AJV raises why
 *  where it meets it. */
function resolvedUrl(ajv: Ajv, baseId: string, ref: string): string | undefined {
  try {
    return resolveUrl(ajv.opts.uriResolver, baseId, ref);
  } catch {
    return undefined;
  }
}

/** Every reference compiling `env` meets, each once, in AJV's order, but one to its own
 *  root, which AJV calls by name. A place holding something other than its keyword takes
 *  is left for AJV to refuse. */
function writtenReferences(ajv: Ajv, env: SchemaEnv, options: TeloKeywordOptions): WrittenReference[] {
  const { uriResolver, schemaId } = ajv.opts;
  const found = new Map<string, WrittenReference>();
  const visit = (schema: unknown, baseId: string): void => {
    if (!isObject(schema)) return;
    for (const keyword of keywordOrder(ajv)) {
      if (schema[keyword] === undefined) continue;
      if (keyword !== "$ref") {
        for (const child of SUBSCHEMAS[keyword]!(schema, ajv.RULES, options)) {
          if (!isObject(child)) continue;
          const id = child[schemaId];
          const childBase = id ? resolvedUrl(ajv, baseId, id) : baseId;
          if (childBase !== undefined) visit(child, childBase);
        }
        continue;
      }
      const ref: unknown = schema.$ref;
      if (typeof ref !== "string") continue;
      if ((ref === "#" || ref === "#/") && baseId === env.root.baseId) continue;
      const url = resolvedUrl(ajv, baseId, ref);
      if (url !== undefined && !found.has(url)) found.set(url, { url, baseId });
    }
  };
  visit(env.schema, env.baseId || getFullPath(uriResolver, env.root.baseId));
  return [...found.values()];
}

/** A link of a chain: `url` read from `root`. */
interface Link {
  readonly root: SchemaEnv;
  readonly url: string;
}

/** A reference being resolved, kept across the compiles it waits for. */
interface Resolution {
  /** The chain's links so far, the last not followed yet. */
  readonly links: Link[];
  readonly met: Set<string>;
  /** The open schemas of the documents on the way: AJV's resolver must find them
   *  compiling, or it compiles them itself. */
  readonly compiling: Set<SchemaEnv>;
}

/** Computes targets through AJV's resolver, never recursing along a chain. */
class ReferenceResolver {
  /** The last link of each chain met, by any of its links. */
  private readonly ends = new Map<string, Link>();
  private readonly roots = new Map<SchemaEnv, number>();

  constructor(private readonly ajv: Ajv) {}

  of(root: SchemaEnv, url: string): Resolution {
    return { links: [{ root, url }], met: new Set(), compiling: new Set() };
  }

  /** The target, or the document to compile before it can be told; neither when AJV is
   *  to refuse the reference, or to overflow on a chain that never ends. */
  advance(
    resolution: Resolution,
    openOf: (document: SchemaEnv) => SchemaEnv | undefined,
  ): { needs?: SchemaEnv; target?: SchemaEnv } {
    const { links, met, compiling } = resolution;
    for (;;) {
      const link = links.at(-1)!;
      const key = this.keyOf(link);
      if (met.has(key)) return {};
      const known = this.ends.get(key);
      if (known) {
        links.push(known);
        continue;
      }
      const document = this.documentOf(link);
      if (document && !document.validate && typeof document.schema === "object") {
        const open = openOf(document);
        if (!open) return { needs: document };
        compiling.add(open);
      }
      met.add(key);
      const next = this.bareLink(link, compiling);
      if (!next) break;
      links.push(next);
    }
    // AJV reads a link naming nothing as the node before it, and one naming its own document whole
    // as nothing, so the end is at most two links back.
    for (let last = links.length - 1; last >= Math.max(0, links.length - 3); last--) {
      const end = links[last]!;
      const target = this.resolve(end, compiling);
      if (!target || (last > 0 && target.schema === target.root.schema)) continue;
      for (let i = 0; i < last; i++) this.ends.set(this.keyOf(links[i]!), end);
      return { target };
    }
    return {};
  }

  private keyOf({ root, url }: Link): string {
    let id = this.roots.get(root);
    if (id === undefined) this.roots.set(root, (id = this.roots.size));
    return `${id} ${url}`;
  }

  private resolve({ root, url }: Link, compiling: ReadonlySet<SchemaEnv>): SchemaEnv | undefined {
    return whileCompiling(this.ajv, compiling, () => resolveSchema.call(this.ajv as unknown as AjvCore, root, url));
  }

  /** The registered document AJV compiles before reading a link's pointer in it; none for
   *  a link read in its own root, or whose place leads back to one met, on which AJV
   *  overflows. */
  private documentOf({ root, url }: Link): SchemaEnv | undefined {
    for (const met = new Set<string>(); !met.has(url) && !this.isWithin(root, url); ) {
      met.add(url);
      const entry = this.registered(url);
      if (typeof entry !== "string") return entry;
      url = entry;
    }
    return undefined;
  }

  /** Whether AJV reads `url` in `root` without looking its document up. */
  private isWithin(root: SchemaEnv, url: string): boolean {
    const { uriResolver } = this.ajv.opts;
    const path = _getFullPath(uriResolver, uriResolver.parse(url));
    return Object.keys(root.schema).length > 0 && path === getFullPath(uriResolver, root.baseId);
  }

  /** What a url's own document is held as: the text is the place of a schema whose `$id`
   *  it is, within the document writing it. */
  private registered(url: string): SchemaEnv | string | undefined {
    const { uriResolver } = this.ajv.opts;
    const id = normalizeId(_getFullPath(uriResolver, uriResolver.parse(url)));
    return this.ajv.refs[id] || this.ajv.schemas[id];
  }

  /** The next link where the node a link's pointer names holds only a `$ref`: AJV's
   *  reading of a pointer, one link of it. */
  private bareLink(link: Link, compiling: ReadonlySet<SchemaEnv>): Link | undefined {
    const { uriResolver, schemaId } = this.ajv.opts;
    const { fragment } = uriResolver.parse(link.url);
    if (fragment?.[0] !== "/") return undefined;
    const entry = this.isWithin(link.root, link.url) ? link.root : this.registered(link.url);
    const document = typeof entry === "string" ? this.resolve({ root: link.root, url: entry }, compiling) : entry;
    if (!document) return undefined;
    let schema: unknown = document.schema;
    let baseId = document.baseId;
    for (const part of fragment.slice(1).split("/")) {
      if (schema === null || typeof schema !== "object") return undefined;
      schema = (schema as SchemaObject)[unescapeFragment(part)];
      const id = isObject(schema) && schema[schemaId];
      if (id && !NAME_KEYED.has(part)) baseId = resolveUrl(uriResolver, baseId, id);
    }
    if (!isObject(schema) || typeof schema.$ref !== "string" || schemaHasRulesButRef(schema, this.ajv.RULES)) return undefined;
    return { root: document.root, url: resolveUrl(uriResolver, baseId, schema.$ref) };
  }
}

/** The pointer parts AJV reads no `$id` beneath, their members being named by the author. */
const NAME_KEYED = new Set(["properties", "patternProperties", "enum", "dependencies", "definitions"]);

/** `run`, with AJV holding `schemas` as being compiled. */
function whileCompiling<T>(ajv: Ajv, schemas: ReadonlySet<SchemaEnv>, run: () => T): T {
  for (const env of schemas) ajv._compilations.add(env);
  try {
    return run();
  } finally {
    for (const env of schemas) ajv._compilations.delete(env);
  }
}

/** A schema whose references are being compiled. */
interface Compiling {
  readonly env: SchemaEnv;
  readonly references: readonly WrittenReference[];
  next: number;
  /** The next reference's resolution where it waits for a compile, or the last one's,
   *  left for AJV to refuse. */
  resolution?: Resolution;
}

/** One compile and those of every target it reaches. */
class ReferenceCompile {
  private readonly resolver: ReferenceResolver;
  private readonly open: Compiling[] = [];
  private readonly openBySchema = new Map<unknown, SchemaEnv[]>();
  /** Every schema entered and every table place written: none is kept once one fails. */
  private readonly entered: SchemaEnv[] = [];
  private readonly written: Link[] = [];

  constructor(
    private readonly ajv: Ajv,
    private readonly options: TeloKeywordOptions,
  ) {
    this.resolver = new ReferenceResolver(ajv);
  }

  /** Compiles `env`, once every target it reaches is. */
  run(env: SchemaEnv): void {
    let failure: { readonly error: unknown } | undefined;
    this.enter(env);
    while (this.open.length > 0) {
      const top = this.open.at(-1)!;
      try {
        if (failure) throw failure.error;
        const needed = this.nextUncompiled(top);
        if (needed) {
          this.enter(needed);
          continue;
        }
      } catch (error) {
        failure = { error };
        this.write(top.env.root, top.references[top.next]!.url, raising(error));
      }
      try {
        this.leave(top);
      } catch (error) {
        failure = { error };
      }
    }
    if (!failure) return;
    for (const { root, url } of this.written) delete root.refs[url];
    for (const each of this.entered) {
      delete each.validate;
      delete each.validateName;
    }
    throw failure.error;
  }

  private enter(env: SchemaEnv): void {
    this.entered.push(env);
    this.open.push({ env, references: writtenReferences(this.ajv, env, this.options), next: 0 });
    const same = this.openBySchema.get(env.schema);
    if (same) same.push(env);
    else this.openBySchema.set(env.schema, [env]);
  }

  /** The next target of `from` to compile before it, undefined once each is linked. */
  private nextUncompiled(from: Compiling): SchemaEnv | undefined {
    for (; from.next < from.references.length; from.next++, from.resolution = undefined) {
      const { url, baseId } = from.references[from.next]!;
      const { root } = from.env;
      // A target linked before is compiled by now, or open.
      if (root.refs[url]) continue;
      const { needs, target } = this.targetOf(from, url);
      if (needs) return needs;
      const local = target ? undefined : root.localRefs?.[url];
      const env = local ? new Env({ schema: local, schemaId: this.ajv.opts.schemaId, root, baseId }) : target;
      // AJV raises here, so it meets no reference after.
      if (!env) return undefined;
      if (inlineRef(env.schema, this.ajv.opts.inlineRefs)) {
        this.write(root, url, env.schema);
        continue;
      }
      const open = env.validate ? undefined : this.openOf(env);
      this.write(root, url, open ?? env);
      if (!env.validate && !open) return env;
    }
    return undefined;
  }

  /** What AJV resolves `url` to, as `ReferenceResolver.advance` answers. */
  private targetOf(from: Compiling, url: string): { needs?: SchemaEnv; target?: SchemaEnv } {
    // AJV registers every schema of no `$id` under "", the last one replacing the others.
    if (url === "") return { target: from.env.root };
    let entry: SchemaEnv | string | undefined;
    while (typeof (entry = this.ajv.refs[url]) === "string") url = entry;
    const target = entry || (this.ajv.schemas[url] as SchemaEnv | undefined);
    if (target) return { target };
    from.resolution ??= this.resolver.of(from.env.root, url);
    return this.resolver.advance(from.resolution, (document) => this.openOf(document));
  }

  /** The open schema AJV takes for an uncompiled `env`, by its own comparison. */
  private openOf(env: SchemaEnv): SchemaEnv | undefined {
    return this.openBySchema.get(env.schema)?.find((each) => each.root === env.root && each.baseId === env.baseId);
  }

  /** Compiles the innermost open schema, every target of it linked, but one raising or
   *  left for AJV to refuse. */
  private leave({ env, resolution }: Compiling): void {
    this.open.pop();
    const same = this.openBySchema.get(env.schema)!;
    same.pop();
    if (same.length === 0) this.openBySchema.delete(env.schema);
    const compiling = resolution?.compiling ?? new Set<SchemaEnv>();
    compiling.delete(env);
    whileCompiling(this.ajv, compiling, () => compileSchema.call(this.ajv as unknown as AjvCore, env));
  }

  private write(root: SchemaEnv, url: string, entry: SchemaEnv | AnySchema): void {
    root.refs[url] = entry;
    this.written.push({ root, url });
  }
}

/** A table entry raising `error` where AJV reads it to link a reference. */
function raising(error: unknown): SchemaEnv {
  return Object.defineProperty(new Env({ schema: {} }), "validate", {
    get() {
      throw error;
    },
  });
}
