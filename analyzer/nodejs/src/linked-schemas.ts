/**
 * **A kind's schema as one self-contained document** — for a host that draws a
 * schema field by field and holds the parsed documents of every loaded module,
 * without a registry: a structured editor's form.
 *
 * Linking rewrites each reference that leaves the document into a local one and
 * hoists what it names into the document's `$defs`, so every reader that follows
 * a document-local pointer — the union selection, the eval-site walk, a form
 * resolving one field at a time — crosses into another module's shape as it
 * crosses into a `$defs` entry. A recursive shape reaches itself by pointer and
 * stays one entry.
 *
 * Followed: a `$ref` to a named shape or a kind's schema (`telo://<Alias>/<Type>`,
 * `telo://Self/<Type>`, the canonical `telo:<Module>/<Type>`), a JSON Pointer
 * into one, a `!ref` written inside a named shape, and an `x-telo-schema-from`
 * anchored at a kind. Each is resolved in the module that DECLARES the schema it
 * is written in, and what is hoisted carries its `extends` parents folded. One
 * that names nothing loaded stays as written, for the reader to say so. The
 * sibling form of `x-telo-schema-from` depends on a resource's values, so it
 * stays too and {@link SchemaLinker.schemaFrom} answers it per slot.
 *
 * Every kind and evaluation environment an annotation names is made canonical
 * (`<Module>.<Name>`) in the module declaring the schema it is written in, a
 * re-exported kind followed to its owner; one naming nothing keeps its text.
 * Annotations are otherwise carried untouched, as is data (`default`, `const`,
 * `enum`, `examples`). A node naming a structural shape is served as the object
 * its members compose. Browser-safe: no Node built-ins.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { parseCanonicalTypeSchemaId, parseTeloTypeRef, structuralShapeSchema } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { AliasResolver } from "./alias-resolver.js";
import { KERNEL_BUILTINS } from "./builtins.js";
import { isCelEnvironmentDoc } from "./cel-environment-document.js";
import { parseExportEntry } from "./export-entries.js";
import {
  authorSchemaChain,
  effectiveAuthorSchema,
  kindRole,
  resolveParent,
  type DefResolver,
} from "./extends-resolution.js";
import { kindDeclarationOf } from "./kind-declaration.js";
import { resolveSchemaPointer } from "./manifest-navigation.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { withCanonicalAnnotationKinds } from "./resolve-schema-ref-kinds.js";
import { navigateJsonPointer } from "./schema-compat.js";
import { readSchemaFrom } from "./schema-from-sites.js";
import { schemaReferenceParts, walkDepthFirst } from "./schema-reference.js";
import { extendingFold, foldTypeExtends, writtenParents } from "./type-field-schema.js";

type Schema = Record<string, any>;

/** A loaded module, as the references its schemas write are resolved in it. */
export interface SchemaModule {
  /** Tells it from every other loaded module; two versions of one are two. */
  readonly id: string;
  /** Its `metadata.name`. */
  readonly name: string;
  /** The loaded modules its imports reached, by alias. */
  readonly imports: ReadonlyMap<string, SchemaModule>;
  /** Its `exports.kinds` / `exports.resources` as written; absent when undeclared. */
  readonly exportedKinds?: readonly string[];
  readonly exportedResources?: readonly string[];
  /** The document it declares under `name`, as written. */
  declaration(name: string): ResourceManifest | undefined;
}

/** What an `x-telo-schema-from` naming a sibling reference derives. */
export type SiblingSchema =
  /** `ref` names the schema in `document`. */
  | { readonly state: "found"; readonly ref: string; readonly document: Schema }
  /** The sibling `field` holds nothing yet, so no shape is decided. */
  | { readonly state: "unset"; readonly field: string }
  /** The sibling names nothing loaded, or nothing declaring the pointed schema. */
  | { readonly state: "missing" };

interface LinkedTarget {
  readonly module: SchemaModule;
  readonly name: string;
  readonly key: string;
}

interface LinkedDocument {
  readonly schema: Schema;
  readonly targets: ReadonlyMap<string, LinkedTarget>;
}

/** A named shape as it is written, linked: its own schema, what that names, and the
 *  shapes its `extends` names — read once a document first folds them. */
interface LinkedShape {
  readonly schema: Schema | undefined;
  readonly targets: ReadonlyMap<string, LinkedTarget>;
  parents?: readonly LinkedTarget[];
}

const LINKED_KEY = "telo-linked:";
const LINKED_REF = `#/$defs/${LINKED_KEY}`;
const SCHEMA_FROM = "x-telo-schema-from";

/** The `$defs` key a document hoisted by linking is held under, `label` naming
 *  what it is (`<Module>.<Type>`). */
export function linkedDefKey(label: string): string {
  return `${LINKED_KEY}${label}`;
}

/** Whether a `$defs` key holds a document linking hoisted, rather than one the
 *  schema's author wrote. */
export function isLinkedDefKey(key: string): boolean {
  return key.startsWith(LINKED_KEY);
}

/** Whether a reference names a document linking hoisted. */
export function isLinkedReference(ref: string): boolean {
  return ref.startsWith(LINKED_REF);
}

/** A reference as a reader should be shown it: a linked one as what it names
 *  (`<Module>.<Type>`, with its pointer), any other as it is. */
export function schemaReferenceLabel(ref: string): string {
  return isLinkedReference(ref) ? ref.slice(LINKED_REF.length) : ref;
}

const isSchema = (value: unknown): value is Schema =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const DATA_KEYS: ReadonlySet<string> = new Set(["default", "const", "enum", "examples"]);
const MAP_KEYS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependencies",
]);

/** `node` with `rewrite` applied to every schema node at or beneath it, the
 *  containers on the way to a rewritten one copied and nothing else. */
function mapSchemaNodes(node: unknown, rewrite: (node: Schema) => Schema): unknown {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) {
    let items: unknown[] | undefined;
    node.forEach((item, index) => {
      const mapped = mapSchemaNodes(item, rewrite);
      if (mapped !== item) (items ??= [...node])[index] = mapped;
    });
    return items ?? node;
  }
  const own = rewrite(node as Schema);
  if (isTaggedSentinel(own)) return own;
  let copy: Schema | undefined = own === node ? undefined : own;
  for (const [key, child] of Object.entries(own)) {
    if (key.startsWith("x-telo-") || DATA_KEYS.has(key)) continue;
    const mapped = MAP_KEYS.has(key) && isSchema(child) ? mapValues(child, rewrite) : mapSchemaNodes(child, rewrite);
    if (mapped === child) continue;
    copy ??= { ...own };
    copy[key] = mapped;
  }
  return copy ?? own;
}

function mapValues(map: Schema, rewrite: (node: Schema) => Schema): Schema {
  let copy: Schema | undefined;
  for (const [key, child] of Object.entries(map)) {
    const mapped = mapSchemaNodes(child, rewrite);
    if (mapped !== child) (copy ??= { ...map })[key] = mapped;
  }
  return copy ?? map;
}

/** `schema` with every node naming a structural shape as the object its members
 *  compose, so a reader sees a slot's members as properties, as the registry's
 *  copy of the kind does. */
function withStructuralMembers(schema: Schema): Schema {
  return mapSchemaNodes(schema, (node) => structuralShapeSchema(node) ?? node) as Schema;
}

const hasBase = (definition: ResourceDefinition): boolean => (definition as { base?: unknown }).base != null;

function linkedRef(target: LinkedTarget, pointer: string): string {
  return `#/$defs/${target.key}${pointer.replace(/^#/, "").replace(/^\/$/, "")}`;
}

/**
 * Links the schemas of one set of loaded modules. Holds each hoisted document
 * once, so every schema linked through one linker shares them; a new set of
 * modules takes a new linker.
 */
export class SchemaLinker {
  private readonly modules = new Map<string, SchemaModule>();
  private readonly scopes = new Map<string, AliasResolver>();
  private readonly annotationScopes = new Map<string, Pick<AliasResolver, "resolveKindResult" | "resolveEnvironment">>();
  private readonly targets = new Map<string, LinkedTarget | null>();
  private readonly takenKeys = new Set<string>();
  private readonly documents = new Map<string, LinkedDocument>();
  private readonly shapes = new Map<LinkedTarget, LinkedShape>();
  private readonly folded = extendingFold<LinkedTarget>({
    identityOf: (target) => target,
    parentsOf: (target) => this.shapeOf(target).parents ?? [],
    schemaOf: (target) => this.shapeOf(target).schema,
  });
  /** Each kind document's copy whose own schema is linked, with what it names. */
  private readonly kinds = new Map<string, ResourceDefinition>();
  private readonly kindTargets = new WeakMap<object, ReadonlyMap<string, LinkedTarget>>();
  private readonly declaring = new WeakMap<object, SchemaModule>();

  /** `schema`, written in `module`, self-contained. The same object when nothing
   *  in it names a loaded module's schema. */
  link(schema: Schema, module: SchemaModule): Schema {
    const targets = new Map<string, LinkedTarget>();
    const own = this.externalized(schema, module, false, targets) as Schema;
    if (targets.size === 0) return own;
    return { ...own, $defs: { ...own.$defs, ...this.hoisted(targets) } };
  }

  /** The author-facing schema of the kind `module` declares under `name`
   *  (`effectiveAuthorSchema`: a merge-form child's parents folded in, a `base:`
   *  child's own), self-contained. Undefined when it declares no kind so named. */
  kindSchema(name: string, module: SchemaModule): Schema | undefined {
    this.modules.set(module.id, module);
    const effective = this.effectiveKindSchema(module, name);
    if (!effective) return undefined;
    const { schema, targets } = effective;
    const linked = targets.size === 0 ? schema : { ...schema, $defs: { ...schema.$defs, ...this.hoisted(targets) } };
    return withStructuralMembers(linked);
  }

  /**
   * The schema a sibling-anchored `x-telo-schema-from` written in `module`'s
   * resource derives: a field the referenced resource itself declares, else a
   * node of its kind's schema. `holder` is the object holding the slot,
   * `resource` the resource's own fields. Undefined for an expression that names
   * no sibling.
   */
  schemaFrom(
    expression: string,
    at: { readonly holder?: Schema; readonly resource?: Schema },
    module: SchemaModule,
  ): SiblingSchema | undefined {
    const anchor = readSchemaFrom(expression);
    if (!anchor || anchor.namesKind) return undefined;
    const enclosing = anchor.absolute ? at.resource : at.holder;
    if (!enclosing) return { state: "missing" };
    const value = enclosing[anchor.anchor];
    if (value === undefined || value === null || value === "") return { state: "unset", field: anchor.anchor };
    const referent = this.referent(value, module);
    if (!referent) return { state: "missing" };
    const declared = this.declaredSchema(navigateJsonPointer(referent.document, anchor.pointer), referent.module);
    if (declared) return { state: "found", ...declared };
    const kind = this.kindTarget(String(referent.document.kind), referent.module);
    if (!kind) return { state: "missing" };
    const document = { $defs: this.hoisted(new Map([[kind.key, kind]])) };
    const ref = linkedRef(kind, `#${anchor.pointer}`);
    return isSchema(resolveSchemaPointer(document, ref)) ? { state: "found", ref, document } : { state: "missing" };
  }

  /** What a value at a reference slot names: the declaration, and the module its
   *  own names are written in. */
  private referent(value: unknown, module: SchemaModule): { document: Schema; module: SchemaModule } | undefined {
    const target = refSentinelTarget(value);
    if (target) {
      if (target.indexes.length > 0) return undefined;
      if (target.alias === undefined || target.alias === "Self") return this.instance(target.name, module);
      const owner = module.imports.get(target.alias);
      return owner && this.instance(target.name, owner);
    }
    if (!isSchema(value) || typeof value.kind !== "string") return undefined;
    const named = typeof value.name === "string" ? this.instance(value.name, module) : undefined;
    return named ?? { document: value, module };
  }

  /** The instance `name` of `module`, or the one it re-exports under that name. */
  private instance(name: string, module: SchemaModule): { document: Schema; module: SchemaModule } | undefined {
    const seen = new Set<string>();
    for (let at: SchemaModule | undefined = module; at; at = reexportedFrom(name, at)) {
      const document = at.declaration(name);
      if (document) return { document: document as Schema, module: at };
      if (seen.has(at.id)) return undefined;
      seen.add(at.id);
    }
    return undefined;
  }

  /** The schema a type field of a declaration in `module` holds or names. */
  private declaredSchema(value: unknown, module: SchemaModule): { ref: string; document: Schema } | undefined {
    const reference = refSentinelTarget(value);
    if (reference) {
      const imported =
        reference.alias === undefined || reference.alias === "Self" ? module : module.imports.get(reference.alias);
      const target =
        imported === module ? this.target(module, reference.name) : imported && this.exportedTarget(imported, reference.name);
      return target && { ref: linkedRef(target, "#"), document: { $defs: this.hoisted(new Map([[target.key, target]])) } };
    }
    if (!isSchema(value)) return undefined;
    const inline = typeof value.kind === "string" && isSchema(value.schema) ? value.schema : undefined;
    const schema = inline ?? (value.type || value.properties || value.$ref ? value : undefined);
    if (!schema) return undefined;
    const targets = new Map<string, LinkedTarget>();
    const own = this.externalized(schema, module, true, targets) as Schema;
    const folded = inline
      ? foldTypeExtends(own, value.extends, (parent) => {
          const target = this.shapeParent(parent, module);
          return target && this.foldedShape(target, targets);
        })
      : own;
    return { ref: "#", document: { ...folded, $defs: { ...folded.$defs, ...this.hoisted(targets) } } };
  }

  /** Every document the targets reach, by its `$defs` key. */
  private hoisted(targets: ReadonlyMap<string, LinkedTarget>): Record<string, Schema> {
    const out: Record<string, Schema> = {};
    const queue = [...targets.values()];
    for (let target = queue.pop(); target; target = queue.pop()) {
      if (Object.hasOwn(out, target.key)) continue;
      const document = this.documentOf(target);
      out[target.key] = document.schema;
      queue.push(...document.targets.values());
    }
    return out;
  }

  private externalized(
    schema: unknown,
    module: SchemaModule,
    /** Whether a `!ref` here names a shape — in a named shape's own schema. */
    shapeRefs: boolean,
    targets: Map<string, LinkedTarget>,
  ): unknown {
    const use = (target: LinkedTarget | undefined, pointer: string): string | undefined => {
      if (!target) return undefined;
      targets.set(target.key, target);
      return linkedRef(target, pointer);
    };
    const canonical = isSchema(schema) ? withCanonicalAnnotationKinds(schema, this.annotationScopeOf(module)) : schema;
    return mapSchemaNodes(canonical, (node) => {
      if (isTaggedSentinel(node)) {
        const named = shapeRefs ? refSentinelTarget(node) : undefined;
        if (!named || named.indexes.length > 0) return node;
        const owner = named.alias === undefined || named.alias === "Self" ? module : module.imports.get(named.alias);
        const $ref = use(owner && this.target(owner, named.name), "#");
        return $ref ? { $ref } : node;
      }
      if (typeof node.$ref === "string") {
        const { shape, pointer } = schemaReferenceParts(node.$ref);
        const $ref = shape === undefined ? undefined : use(this.shapeTarget(shape, module), pointer);
        return $ref ? { ...node, $ref } : node;
      }
      const from = node[SCHEMA_FROM];
      const anchor = typeof from === "string" ? readSchemaFrom(from) : undefined;
      if (!anchor?.namesKind) return node;
      const $ref = use(this.kindTarget(anchor.anchor, module), `#${anchor.pointer}`);
      if (!$ref) return node;
      const { [SCHEMA_FROM]: _followed, ...beside } = node;
      return { ...beside, $ref };
    });
  }

  /** The document of a target: its schema with its parents folded, every
   *  reference in it resolving from the document it is hoisted into. */
  private documentOf(target: LinkedTarget): LinkedDocument {
    const known = this.documents.get(target.key);
    if (known) return known;
    const declaration = target.module.declaration(target.name)!;
    let document: LinkedDocument;
    const kind = kindDeclarationOf(declaration) ? this.effectiveKindSchema(target.module, target.name) : undefined;
    if (kind) {
      document = { schema: relocated(kind.schema, target), targets: kind.targets };
    } else {
      const targets = new Map<string, LinkedTarget>();
      document = { schema: relocated(this.foldedShape(target, targets) as Schema, target), targets };
    }
    this.documents.set(target.key, document);
    return document;
  }

  /** A kind's author schema with its parents folded, and what its own and its
   *  parents' schemas name. */
  private effectiveKindSchema(
    module: SchemaModule,
    name: string,
  ): { schema: Schema; targets: Map<string, LinkedTarget> } | undefined {
    const kind = this.kindCopy(module, name);
    if (!kind) return undefined;
    const targets = new Map<string, LinkedTarget>();
    const chain = authorSchemaChain(kind, this.resolveKind);
    const beyond = !hasBase(chain[0]!) ? resolveParent(chain[0], this.resolveKind) : undefined;
    // A kind extending itself has no parents to fold; it is reported where it is written.
    const schema =
      beyond && chain.includes(beyond) ? ((kind.schema ?? {}) as Schema) : effectiveAuthorSchema(kind, this.resolveKind);
    for (const folded of chain) {
      for (const [key, named] of this.kindTargets.get(folded) ?? []) targets.set(key, named);
    }
    return { schema, targets };
  }

  /** The shape `target` with its parents folded, `targets` gaining what its own and
   *  its parents' schemas name. */
  private foldedShape(target: LinkedTarget, targets: Map<string, LinkedTarget>): Schema | undefined {
    const met = new Set<LinkedTarget>();
    const linker = this;
    walkDepthFirst<{ node: LinkedTarget }>({ node: target }, function* ({ node }) {
      if (met.has(node)) return;
      met.add(node);
      const shape = linker.shapeOf(node);
      for (const [key, named] of shape.targets) targets.set(key, named);
      if (shape.parents) {
        for (const parent of shape.parents) yield { node: parent };
        return;
      }
      // A target takes its key when first named, so one parent is read whole before the next is named.
      const parents: LinkedTarget[] = [];
      for (const written of writtenParents((node.module.declaration(node.name) as Schema).extends)) {
        const parent = linker.shapeParent(written, node.module);
        if (!parent) continue;
        parents.push(parent);
        yield { node: parent };
      }
      shape.parents = parents;
    });
    return this.folded(target);
  }

  private shapeOf(target: LinkedTarget): LinkedShape {
    let shape = this.shapes.get(target);
    if (!shape) {
      const targets = new Map<string, LinkedTarget>();
      const declaration = target.module.declaration(target.name) as Schema;
      const schema = this.externalized(declaration.schema, target.module, true, targets) as Schema | undefined;
      this.shapes.set(target, (shape = { schema, targets }));
    }
    return shape;
  }

  /** A shape's `extends` entry: `<Module>.<Name>`, or the declaring module's own
   *  name, else the one shape of that name any module it reaches declares. */
  private shapeParent(parent: unknown, module: SchemaModule): LinkedTarget | undefined {
    if (typeof parent !== "string") return undefined;
    const dot = parent.indexOf(".");
    if (dot !== -1) {
      const owner = this.moduleNamed(parent.slice(0, dot), module);
      return owner && this.target(owner, parent.slice(dot + 1));
    }
    const own = this.target(module, parent);
    if (own) return own;
    const others = [...this.reachable(module)].flatMap((each) => this.target(each, parent) ?? []);
    return others.length === 1 ? others[0] : undefined;
  }

  private shapeTarget(shape: string, module: SchemaModule): LinkedTarget | undefined {
    const authored = parseTeloTypeRef(shape);
    if (authored) {
      if (authored.authority === "Self") return this.target(module, authored.typeName);
      const imported = module.imports.get(authored.authority);
      return imported && this.exportedTarget(imported, authored.typeName);
    }
    const canonical = parseCanonicalTypeSchemaId(shape);
    const owner = canonical ? this.moduleNamed(canonical.moduleName, module) : undefined;
    return owner && this.target(owner, canonical!.typeName);
  }

  private kindTarget(kind: string, module: SchemaModule): LinkedTarget | undefined {
    const canonical = this.scopeOf(module).resolveKind(kind);
    const owned = canonical === undefined ? undefined : this.ownedKind(canonical);
    return owned && this.target(owned.module, owned.name);
  }

  /** The schema `module` declares under `name`, or undefined when it declares
   *  none: a kind's, or a named shape's. */
  /** `name` as an import of `module` reaches it: declared there, or re-exported
   *  through `exports.resources` from the module declaring it. */
  private exportedTarget(module: SchemaModule, name: string): LinkedTarget | undefined {
    return this.target(this.instance(name, module)?.module ?? module, name);
  }

  private target(module: SchemaModule, name: string): LinkedTarget | undefined {
    const id = `${module.id}.${name}`;
    const known = this.targets.get(id);
    if (known !== undefined) return known ?? undefined;
    this.modules.set(module.id, module);
    const declaration = module.declaration(name);
    const target =
      declaration && (kindDeclarationOf(declaration) || this.isShape(declaration, module))
        ? { module, name, key: this.keyFor(`${module.name}.${name}`) }
        : null;
    this.targets.set(id, target);
    return target ?? undefined;
  }

  /** A key no other target took: two loaded versions of a module share a name. */
  private keyFor(label: string): string {
    let key = `${LINKED_KEY}${label}`;
    for (let n = 2; this.takenKeys.has(key); n++) key = `${LINKED_KEY}${label}@${n}`;
    this.takenKeys.add(key);
    return key;
  }

  private isShape(declaration: ResourceManifest, module: SchemaModule): boolean {
    if (!isSchema((declaration as Schema).schema)) return false;
    const canonical = this.scopeOf(module).resolveKind(String(declaration.kind));
    const kind = canonical === undefined ? undefined : this.kindNamed(canonical);
    return kindRole(kind, this.resolveKind) === "Telo.Type";
  }

  /** Resolves a kind in the module declaring the definition that names it. */
  private readonly resolveKind: DefResolver = (kind, from) => {
    const module = from && this.declaring.get(from);
    const canonical = module ? this.scopeOf(module).resolveKind(kind) : kind;
    return canonical === undefined ? undefined : this.kindNamed(canonical);
  };

  private kindNamed(canonical: string): ResourceDefinition | undefined {
    const owned = this.ownedKind(canonical);
    if (owned) return this.kindCopy(owned.module, owned.name);
    return KERNEL_BUILTINS.find((builtin) => `Telo.${builtin.metadata.name}` === canonical);
  }

  /** The module and name of a kind spelled `<module id>.<Kind>`. */
  private ownedKind(canonical: string): { module: SchemaModule; name: string } | undefined {
    const dot = canonical.lastIndexOf(".");
    const module = this.modules.get(canonical.slice(0, dot));
    return module && { module, name: canonical.slice(dot + 1) };
  }

  private kindCopy(module: SchemaModule, name: string): ResourceDefinition | undefined {
    const id = `${module.id}.${name}`;
    const known = this.kinds.get(id);
    if (known) return known;
    const definition = kindDeclarationOf(module.declaration(name));
    if (!definition) return undefined;
    const targets = new Map<string, LinkedTarget>();
    const copy = {
      ...definition,
      schema: isSchema(definition.schema) ? this.externalized(definition.schema, module, false, targets) : undefined,
    } as ResourceDefinition;
    this.kinds.set(id, copy);
    this.kindTargets.set(copy, targets);
    this.declaring.set(copy, module);
    return copy;
  }

  /** The module's alias table answering by module name, the spelling an
   *  annotation's canonical name takes. */
  private annotationScopeOf(module: SchemaModule): Pick<AliasResolver, "resolveKindResult" | "resolveEnvironment"> {
    const known = this.annotationScopes.get(module.id);
    if (known) return known;
    const scope = this.scopeOf(module);
    const spelled = (canonical: string): string => {
      const dot = canonical.lastIndexOf(".");
      const owner = this.modules.get(canonical.slice(0, dot));
      return owner ? `${owner.name}${canonical.slice(dot)}` : canonical;
    };
    const named: Pick<AliasResolver, "resolveKindResult" | "resolveEnvironment"> = {
      resolveKindResult: (kind) => {
        const result = scope.resolveKindResult(kind);
        return result.status === "ok" ? { status: "ok", kind: spelled(result.kind) } : result;
      },
      resolveEnvironment: (name) => {
        const canonical = scope.resolveEnvironment(name);
        return canonical === undefined ? undefined : spelled(canonical);
      },
    };
    this.annotationScopes.set(module.id, named);
    return named;
  }

  /** The evaluation environments `module` exports through `exports.resources`,
   *  by the name each is exported under, spelled by the declaring module's id. */
  private exportedEnvironments(module: SchemaModule): Record<string, string> {
    const out: Record<string, string> = {};
    for (const entry of module.exportedResources ?? []) {
      const { name, alias } = parseExportEntry(entry);
      const from = alias === undefined ? module : module.imports.get(alias);
      const found = from && this.instance(name, from);
      if (!found || !isCelEnvironmentDoc(found.document)) continue;
      this.modules.set(found.module.id, found.module);
      out[name] = `${found.module.id}.${name}`;
    }
    return out;
  }

  /** The module's alias table, its targets spelled by module id. */
  private scopeOf(module: SchemaModule): AliasResolver {
    const known = this.scopes.get(module.id);
    if (known) return known;
    const scope = new AliasResolver();
    this.scopes.set(module.id, scope);
    this.modules.set(module.id, module);
    scope.registerUngatedAlias("Telo", "Telo");
    scope.registerUngatedAlias(module.name, module.id);
    for (const [alias, target] of module.imports) {
      this.modules.set(target.id, target);
      scope.registerImport(alias, target.id, target.exportedKinds?.filter((kind) => !kind.includes(".")));
      scope.registerEnvironmentExports(alias, this.exportedEnvironments(target));
      for (const entry of target.exportedKinds ?? []) {
        const dot = entry.indexOf(".");
        const canonical = dot === -1 ? undefined : this.scopeOf(target).resolveKind(entry);
        if (canonical !== undefined) scope.registerKindReExport(alias, entry.slice(dot + 1), canonical);
      }
    }
    scope.registerUngatedAlias("Self", module.id);
    return scope;
  }

  private moduleNamed(name: string, from: SchemaModule): SchemaModule | undefined {
    for (const module of this.reachable(from)) if (module.name === name) return module;
    return undefined;
  }

  /** `from` and every module its imports reach, nearest first. */
  private *reachable(from: SchemaModule): Iterable<SchemaModule> {
    const seen = new Set<string>([from.id]);
    const queue = [from];
    for (let module = queue.shift(); module; module = queue.shift()) {
      yield module;
      for (const target of module.imports.values()) {
        if (seen.has(target.id)) continue;
        seen.add(target.id);
        queue.push(target);
      }
    }
  }
}

/** The module `module` re-exports the instance `name` from. */
function reexportedFrom(name: string, module: SchemaModule): SchemaModule | undefined {
  for (const entry of module.exportedResources ?? []) {
    const dot = entry.indexOf(".");
    if (dot === -1 || entry.slice(dot + 1) !== name) continue;
    const owner = module.imports.get(entry.slice(0, dot));
    if (owner) return owner;
  }
  return undefined;
}

/** `schema` as it reads once hoisted as `target`: its own local pointers start
 *  at the entry that holds it. */
function relocated(schema: Schema, target: LinkedTarget): Schema {
  return mapSchemaNodes(schema, (node) => {
    const ref = node.$ref;
    if (typeof ref !== "string" || !ref.startsWith("#") || isLinkedReference(ref)) return node;
    return { ...node, $ref: linkedRef(target, ref) };
  }) as Schema;
}
