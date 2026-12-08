/**
 * Local bind endpoints, as a resource holds them.
 *
 * An endpoint is a resource field whose schema names a structural shape declaring
 * `bind` (`readStructuralShapeSlot`): the shape says which member is the interface
 * and which the port, so nothing here names a type. What the port checks read of one
 * is its port value and its address as WRITTEN — a literal, the member left unset (its
 * default), or a plain chain to a module input — never a value from the environment.
 *
 * A resource of a templated kind holds an endpoint too where its body forwards one of
 * the resource's own fields, as a bare `self.<path>`, to an entry's endpoint port —
 * directly, through a nested templated entry, or through a `base:` mapping onto an
 * inherited body ({@link BindReader}). Its address is then whatever the body writes
 * there: a literal, the endpoint's default, or another forwarded field, read in the
 * resource with the template field's default when it is unset.
 *
 * Browser-safe.
 */
import { readStructuralShapeSlot, structuralShapeSchema, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { expansionTagOf, isExpansionSentinel, isTaggedSentinel, plainChainOf } from "@telorun/templating";
import { moduleScopedDefResolver } from "./alias-resolver.js";
import type { AnalysisRegistry } from "./analysis-registry.js";
import type { DefResolver } from "./extends-resolution.js";
import { definitionInScope } from "./module-alias-scope.js";
import { readBaseMapping, selfForwardPath, templateRunnerOf } from "./template-forward.js";
import { kindScopeOf, printWrittenKind } from "./kind-spelling.js";

type Schema = Record<string, unknown>;

/** An address as written: judged as a literal, read through a module input, or not judged. */
export type WrittenAddress =
  | { readonly literal: string; readonly unset?: true }
  /** Read through a module input; `default` is that input's own, for a supplier leaving it unset. */
  | { readonly input: string; readonly default?: string }
  | { readonly unjudged: true };

/** One bind endpoint field of a resource. */
export interface BindEndpoint {
  /** The dotted path of the endpoint's value (`listen`). */
  readonly path: string;
  /** The dotted path of its address member (`listen.address`). */
  readonly addressPath: string;
  /** The dotted path of its port member (`listen.port`). */
  readonly portPath: string;
  readonly port: unknown;
  /** The address written, or undefined when the member is unset. */
  readonly address: unknown;
  /** The address member's default, the value an unset address binds. */
  readonly addressDefault: string | undefined;
}

/** A bind endpoint a resource holds or forwards, as the port checks read it. */
export interface ReadBindEndpoint {
  /** The port value, as the resource writes it. */
  readonly port: unknown;
  readonly address: WrittenAddress;
  /** How a finding names it (`'listen'`). */
  readonly label: string;
  /** Where a finding about its address is anchored in the resource. */
  readonly anchor: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A local `#/…` reference followed against `root`, once per hop. */
function followed(schema: unknown, root: Schema): Schema | undefined {
  let node = schema;
  for (let hop = 0; hop < 16 && isRecord(node) && typeof node.$ref === "string" && node.$ref.startsWith("#"); hop++) {
    let target: unknown = root;
    for (const part of node.$ref.slice(1).split("/").filter(Boolean)) {
      target = isRecord(target) ? target[part.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
    }
    node = target;
  }
  return isRecord(node) ? node : undefined;
}

/** Every bind endpoint field `manifest` holds, walked beside `schema`. */
export function bindEndpointsOf(manifest: ResourceManifest, schema: Schema | undefined): BindEndpoint[] {
  const out: BindEndpoint[] = [];
  if (!schema) return out;
  const walk = (value: unknown, node: Schema | undefined, path: string, depth: number): void => {
    if (!node || depth > 32 || isTaggedSentinel(value)) return;
    const shape = readStructuralShapeSlot(node);
    const bind = shape?.entry?.bind;
    if (bind && isRecord(value)) {
      const composed = structuralShapeSchema(node)!;
      const member = (composed.properties as Record<string, unknown>)[bind.address];
      out.push({
        path,
        addressPath: `${path}.${bind.address}`,
        portPath: `${path}.${bind.port}`,
        port: value[bind.port],
        address: value[bind.address],
        addressDefault: defaultOf(member),
      });
      return;
    }
    if (Array.isArray(value)) {
      const items = followed(node.items, schema);
      value.forEach((item, i) => walk(item, items, `${path}[${i}]`, depth + 1));
      return;
    }
    if (!isRecord(value)) return;
    const properties = isRecord(node.properties) ? node.properties : {};
    for (const [key, child] of Object.entries(value)) {
      walk(child, followed(properties[key], schema), path ? `${path}.${key}` : key, depth + 1);
    }
  };
  for (const [key, value] of Object.entries(manifest)) {
    if (key === "kind" || key === "metadata") continue;
    walk(value, followed((schema.properties as Record<string, unknown> | undefined)?.[key], schema), key, 0);
  }
  return out;
}

/** A schema node's string default, read through `allOf`. */
function defaultOf(node: unknown): string | undefined {
  if (!isRecord(node)) return undefined;
  if (typeof node.default === "string") return node.default;
  if (Array.isArray(node.allOf)) {
    for (const conjunct of node.allOf) {
      const found = defaultOf(conjunct);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The string default `schema` declares at the property path `path`. */
function defaultAt(schema: Schema | undefined, path: readonly string[]): string | undefined {
  if (!schema) return undefined;
  let node: Schema | undefined = schema;
  for (const key of path) {
    const properties: unknown = node?.properties;
    node = followed(isRecord(properties) ? properties[key] : undefined, schema);
    if (!node) return undefined;
  }
  return defaultOf(node);
}

/** The `variables.<name>` a value is a plain chain to, or undefined. */
export function variableChainOf(value: unknown): string | undefined {
  const chain = plainChainOf(value);
  const match = chain === undefined ? null : /^variables\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(chain);
  return match?.[1];
}

/** The `ports.<name>` a value is a plain chain to, or undefined. */
export function portChainOf(value: unknown): string | undefined {
  const chain = plainChainOf(value);
  const match = chain === undefined ? null : /^ports\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(chain);
  return match?.[1];
}

/** An endpoint's address as written, in the module that wrote it. */
export function writtenAddressOf(endpoint: BindEndpoint): WrittenAddress {
  if (endpoint.address === undefined) {
    return endpoint.addressDefault === undefined ? { unjudged: true } : { literal: endpoint.addressDefault, unset: true };
  }
  return addressValue(endpoint.address);
}

/** A written address value: a literal, a plain chain to a module input, or not judged. */
function addressValue(value: unknown): WrittenAddress {
  if (typeof value === "string") return { literal: value };
  const input = variableChainOf(value);
  return input === undefined ? { unjudged: true } : { input };
}

/** What a templated kind's body writes at a forwarded endpoint's address, in the
 *  kind's own terms: a literal, one of its own fields, or nothing judged. */
type ForwardedAddress =
  | { readonly literal: string; readonly unset?: true }
  /** One of the kind's own fields; `default` is what an unset one binds. */
  | { readonly self: readonly string[]; readonly default?: string }
  | { readonly unjudged: true };

/** A field of a templated kind its body forwards to a bind endpoint's port. */
interface ForwardedBind {
  /** The kind's own field forwarded as the port. */
  readonly port: readonly string[];
  readonly address: ForwardedAddress;
  /** The endpoint it reaches: `<Kind>/<entry>`'s `'<path>'`, innermost. */
  readonly endpoint: string;
}

/** What a bind reader asks of the registry. */
export interface BindScope {
  /** The definition `kind` names, spelled in the module `writtenIn` (a metadata) stamps. */
  readonly definitionOf: (kind: string, writtenIn: unknown) => ResourceDefinition | undefined;
  /** A definition's effective schema. */
  readonly schemaOf: (definition: ResourceDefinition | undefined) => Schema | undefined;
  /** An `extends` target, resolved from the definition naming it. */
  readonly resolveDef: DefResolver;
}

/** A scope member, with the metadata its kind is spelled in. */
export interface HeldMember {
  readonly declaration: ResourceManifest;
  readonly writtenIn: unknown;
}

function valueAt(holder: unknown, path: readonly string[]): unknown {
  let node = holder;
  for (const key of path) node = isRecord(node) && !isTaggedSentinel(node) ? node[key] : undefined;
  return node;
}

/**
 * The bind endpoints of resources, read through one registry: each resource's own
 * endpoint fields and the fields its templated kind forwards to one. A kind's
 * forwards are read once per reader.
 */
export class BindReader {
  private readonly forwards = new WeakMap<object, readonly ForwardedBind[]>();

  constructor(private readonly scope: BindScope) {}

  /** The effective schema of `manifest`'s kind, spelled in the module `writtenIn` stamps. */
  schemaOf(manifest: ResourceManifest, writtenIn: unknown = manifest.metadata): Schema | undefined {
    return typeof manifest.kind === "string" ? this.scope.schemaOf(this.scope.definitionOf(manifest.kind, writtenIn)) : undefined;
  }

  /** Every endpoint `manifest` holds, its kind spelled in the module `writtenIn` stamps. */
  endpointsOf(manifest: ResourceManifest, writtenIn: unknown = manifest.metadata): ReadBindEndpoint[] {
    if (typeof manifest.kind !== "string") return [];
    const definition = this.scope.definitionOf(manifest.kind, writtenIn);
    const out: ReadBindEndpoint[] = bindEndpointsOf(manifest, this.scope.schemaOf(definition)).map((endpoint) => ({
      port: endpoint.port,
      address: writtenAddressOf(endpoint),
      label: `'${endpoint.path}'`,
      anchor: endpoint.address === undefined ? endpoint.path : endpoint.addressPath,
    }));
    for (const bind of definition ? this.forwardedBindsOf(definition) : []) {
      const address = this.addressIn(manifest, bind.address);
      out.push({
        port: valueAt(manifest, bind.port),
        address: address.read,
        label: `'${bind.port.join(".")}' (forwarded to ${bind.endpoint})`,
        anchor: address.anchor ?? bind.port.join("."),
      });
    }
    return out;
  }

  /** Every scope member `manifest` holds, at any depth, each with the metadata its
   *  kind is spelled in — its holder's module. */
  membersOf(manifest: ResourceManifest, writtenIn: unknown = manifest.metadata): HeldMember[] {
    const out: HeldMember[] = [];
    const visit = (holder: ResourceManifest, depth: number): void => {
      if (depth > 32 || typeof holder.kind !== "string") return;
      const schema = this.scope.schemaOf(this.scope.definitionOf(holder.kind, writtenIn));
      const properties = isRecord(schema?.properties) ? schema!.properties : {};
      for (const [field, node] of Object.entries(properties)) {
        const resolved = followed(node, schema!);
        if (!isRecord(node) || !(("x-telo-scope" in node) || (resolved && "x-telo-scope" in resolved))) continue;
        const members = (holder as Record<string, unknown>)[field];
        if (!Array.isArray(members)) continue;
        for (const member of members) {
          if (!isRecord(member) || isExpansionSentinel(member) || typeof member.kind !== "string") continue;
          if (typeof (member.metadata as { name?: unknown } | undefined)?.name !== "string") continue;
          out.push({ declaration: member as ResourceManifest, writtenIn });
          visit(member as ResourceManifest, depth + 1);
        }
      }
    };
    visit(manifest, 0);
    return out;
  }

  /** The address a forward reads, in the resource holding it, and the field it is written at. */
  private addressIn(manifest: ResourceManifest, address: ForwardedAddress): { read: WrittenAddress; anchor?: string } {
    if (!("self" in address)) return { read: address };
    const value = valueAt(manifest, address.self);
    if (value === undefined) {
      return { read: address.default === undefined ? { unjudged: true } : { literal: address.default, unset: true } };
    }
    return { read: addressValue(value), anchor: address.self.join(".") };
  }

  /** The fields `definition`'s body forwards to a bind endpoint's port. */
  private forwardedBindsOf(definition: ResourceDefinition): readonly ForwardedBind[] {
    const known = this.forwards.get(definition);
    if (known) return known;
    // A kind recurring through its own body forwards nothing more.
    this.forwards.set(definition, []);
    const found = this.readForwards(definition);
    this.forwards.set(definition, found);
    return found;
  }

  private readForwards(definition: ResourceDefinition): ForwardedBind[] {
    const runner = templateRunnerOf(definition, this.scope.resolveDef);
    if (!runner) return [];
    const schema = this.scope.schemaOf(definition);
    if (runner !== definition) return this.throughInheritance(definition, runner, schema);
    const out: ForwardedBind[] = [];
    for (const entry of bodyDeclarations(definition)) {
      const entries: HeldMember[] = [{ declaration: entry, writtenIn: definition.metadata }, ...this.membersOf(entry, definition.metadata)];
      for (const held of entries) {
        const kind = String(held.declaration.kind);
        const shown = printWrittenKind(kind, kindScopeOf(definition));
        const name = held.declaration.metadata?.name;
        const entryName = typeof name === "string" ? `${shown}/${name}` : `the inline ${shown}`;
        const entryDefinition = this.scope.definitionOf(kind, definition.metadata);
        for (const endpoint of bindEndpointsOf(held.declaration, this.scope.schemaOf(entryDefinition))) {
          const port = selfForwardPath(endpoint.port);
          if (!port) continue;
          out.push({
            port,
            address: this.bodyAddress(endpoint.address, endpoint.addressDefault, schema),
            endpoint: `${entryName}'s '${endpoint.path}'`,
          });
        }
        for (const inner of entryDefinition ? this.forwardedBindsOf(entryDefinition) : []) {
          const port = selfForwardPath(valueAt(held.declaration, inner.port));
          if (!port) continue;
          out.push({ port, address: this.nestedAddress(held.declaration, inner.address, schema), endpoint: inner.endpoint });
        }
      }
    }
    return out;
  }

  /** An inherited body's forwards, as the child's own fields: verbatim without
   *  `base:`, through the mapping's verbatim forwards with one. */
  private throughInheritance(definition: ResourceDefinition, runner: ResourceDefinition, schema: Schema | undefined): ForwardedBind[] {
    const base = (definition as { base?: unknown }).base;
    const own = (path: readonly string[]): string[] | undefined => (base == null ? [...path] : childPath(base, path));
    const out: ForwardedBind[] = [];
    for (const bind of this.forwardedBindsOf(runner)) {
      const port = own(bind.port);
      if (!port) continue;
      out.push({ port, address: this.inheritedAddress(bind.address, base, own, schema), endpoint: bind.endpoint });
    }
    return out;
  }

  /** An inherited body's address, in the child's terms: one of the runner's fields
   *  the child forwards is the child's field; one a `base:` mapping writes is what
   *  it writes there; one it leaves out binds the runner's default. */
  private inheritedAddress(
    address: ForwardedAddress,
    base: unknown,
    own: (path: readonly string[]) => string[] | undefined,
    schema: Schema | undefined,
  ): ForwardedAddress {
    if (!("self" in address)) return address;
    const self = own(address.self);
    if (self) return { self, ...withDefault(defaultAt(schema, self) ?? address.default) };
    const mapped = valueAt(readBaseMapping(base, { forward: () => undefined, opaque: () => OPAQUE }), address.self);
    if (typeof mapped === "string") return { literal: mapped };
    if (mapped === undefined) return address.default === undefined ? { unjudged: true } : { literal: address.default, unset: true };
    return { unjudged: true };
  }

  /** An endpoint address a body entry writes, in the defining kind's terms. */
  private bodyAddress(written: unknown, endpointDefault: string | undefined, schema: Schema | undefined): ForwardedAddress {
    if (written === undefined) return endpointDefault === undefined ? { unjudged: true } : { literal: endpointDefault, unset: true };
    if (typeof written === "string") return { literal: written };
    const self = selfForwardPath(written);
    return self ? { self, ...withDefault(defaultAt(schema, self) ?? endpointDefault) } : { unjudged: true };
  }

  /** A nested templated entry's forwarded address, read off the value the entry
   *  writes at the field it forwards. */
  private nestedAddress(entry: ResourceManifest, inner: ForwardedAddress, schema: Schema | undefined): ForwardedAddress {
    if (!("self" in inner)) return inner;
    const written = valueAt(entry, inner.self);
    if (written === undefined) return inner.default === undefined ? { unjudged: true } : { literal: inner.default, unset: true };
    if (typeof written === "string") return { literal: written };
    const self = selfForwardPath(written);
    return self ? { self, ...withDefault(defaultAt(schema, self) ?? inner.default) } : { unjudged: true };
  }
}

/** What a `base:` mapping's expression stands for: nothing a check can read. */
const OPAQUE = Symbol("opaque");

/**
 * Every declaration a definition's body may create: its `resources:` entries and
 * its inline `targets:`, each option of a choice and a loop's emitted entry
 * included — the forwards are read over every way a consumer may expand the body.
 */
function bodyDeclarations(definition: ResourceDefinition): ResourceManifest[] {
  const out: ResourceManifest[] = [];
  const visit = (item: unknown, depth: number): void => {
    if (depth > 16) return;
    if (Array.isArray(item)) {
      for (const each of item) visit(each, depth + 1);
      return;
    }
    if (!isRecord(item)) return;
    const tag = expansionTagOf(item);
    if (tag === "if") {
      visit(item.then, depth + 1);
      visit(item.else, depth + 1);
    } else if (tag === "switch") {
      for (const option of Object.values(isRecord(item.cases) ? item.cases : {})) visit(option, depth + 1);
      visit(item.default, depth + 1);
    } else if (tag === "for-each") {
      visit(item.emit, depth + 1);
    } else if (typeof item.kind === "string") {
      out.push(item as ResourceManifest);
    }
  };
  const body = definition as unknown as Record<string, unknown>;
  for (const field of ["resources", "targets"]) visit(body[field], 0);
  return out;
}

function withDefault(value: string | undefined): { default?: string } {
  return value === undefined ? {} : { default: value };
}

/** The child's own path a `base:` mapping forwards verbatim to the runner's
 *  `path`: the forward placed at the longest prefix of it. */
function childPath(base: unknown, path: readonly string[]): string[] | undefined {
  let best: { from: readonly string[]; at: number } | undefined;
  readBaseMapping(base, {
    forward: (from, at) => {
      const leads = at.length <= path.length && at.every((segment, i) => String(segment) === path[i]);
      if (leads && (!best || at.length > best.at)) best = { from, at: at.length };
      return undefined;
    },
    opaque: () => undefined,
  });
  return best ? [...best.from, ...path.slice(best.at)] : undefined;
}

/** A reader over `registry`'s definitions and alias scopes; `rootModules` are the
 *  entry's own modules, whose kinds resolve through the entry's aliases. */
export function bindReaderOf(registry: AnalysisRegistry, rootModules: ReadonlySet<string>): BindReader {
  const { definitions, aliases, aliasesByModule } = registry._context();
  return new BindReader({
    definitionOf: (kind, writtenIn) =>
      definitions
        ? (definitionInScope(definitions, kind, writtenIn as { module?: unknown } | undefined, aliases, aliasesByModule) as
            | ResourceDefinition
            | undefined)
        : undefined,
    schemaOf: (definition) => definitions?.effectiveSchemaOf(definition) as Schema | undefined,
    resolveDef: definitions
      ? moduleScopedDefResolver<ResourceDefinition>(definitions, aliases, { aliasesByModule: aliasesByModule ?? new Map(), rootModules })
      : () => undefined,
  });
}
