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
 * The reader is lifted: a value a choice decides is read once per option, each
 * endpoint with where it holds — its resource's holding and the options on the way
 * to its port and to its address ({@link ValueReading}). Over one configuration
 * nothing chooses and the holding is the one given ({@link AS_WRITTEN}).
 *
 * Browser-safe.
 */
import { readStructuralShapeSlot, structuralShapeSchema, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { expansionTagOf, isExpansionSentinel, isTaggedSentinel, plainChainOf } from "@telorun/templating";
import { moduleScopedDefResolver, type AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import type { AnalysisRegistry } from "./analysis-registry.js";
import type { DefResolver } from "./extends-resolution.js";
import { definitionInScope } from "./module-alias-scope.js";
import { readApplicationSourceSlot } from "./application-source-slot.js";
import { readBaseMapping, selfForwardPath, templateRunnerOf } from "./template-forward.js";
import { pathText } from "./template-expansion.js";
import { kindScopeOf, printWrittenKind } from "./kind-spelling.js";

type Schema = Record<string, unknown>;

/** An address as written: judged as a literal, read through a module input, or not judged. */
export type WrittenAddress =
  | { readonly literal: string; readonly unset?: true }
  /** Read through a module input; `default` is that input's own, for a supplier leaving it unset. */
  | { readonly input: string; readonly default?: string }
  | { readonly unjudged: true };

type Keys = readonly (string | number)[];

/** How a value a choice may decide is read: each value it stands for, with the
 *  holding met with where that value is there. */
export interface ValueReading<H> {
  options(value: unknown, holding: H): readonly { readonly value: unknown; readonly holding: H }[];
}

/** The reading of values no choice decides: each is itself, where it is given. */
export const AS_WRITTEN: ValueReading<undefined> = { options: (value, holding) => [{ value, holding }] };

/** One bind endpoint field of a resource, as one reading of it holds it. */
export interface BindEndpoint<H = undefined> {
  /** The keys of the endpoint's value (`["listen"]`). */
  readonly keys: Keys;
  /** Its address and port members' keys beneath it. */
  readonly addressKey: string;
  readonly portKey: string;
  readonly port: unknown;
  /** The address written, or undefined when the member is unset. */
  readonly address: unknown;
  /** The address member's default, the value an unset address binds. */
  readonly addressDefault: string | undefined;
  /** Where this reading holds: the resource's, and the options on the way to its
   *  port and to its address. */
  readonly holding: H;
}

/** A bind endpoint a resource holds or forwards, as the port checks read it,
 *  with where it holds. */
export interface HeldBindEndpoint<H> {
  /** The port value, as the resource writes it. */
  readonly port: unknown;
  readonly address: WrittenAddress;
  /** How a finding names it: the endpoint's own keys, or the field a template
   *  forwards and the endpoint it reaches. */
  readonly named: { readonly keys: Keys } | { readonly forwarded: string; readonly endpoint: string };
  /** The keys in the resource a finding about its address is anchored at. */
  readonly anchor: Keys;
  readonly holding: H;
}

/** How a finding names an endpoint, its keys written as `path` writes them. */
export function endpointLabel(named: HeldBindEndpoint<unknown>["named"], path: (keys: Keys) => string): string {
  return "keys" in named ? `'${path(named.keys)}'` : `'${named.forwarded}' (forwarded to ${named.endpoint})`;
}

/** A bind endpoint over one configuration: as {@link HeldBindEndpoint}, named and
 *  anchored by its path in the resource. */
export interface ReadBindEndpoint {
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
  return heldBindEndpointsOf(manifest, schema, undefined, AS_WRITTEN);
}

/** Every bind endpoint field `value` — a resource — holds, walked beside
 *  `schema`, each option of a choice on the way read with where it is. */
export function heldBindEndpointsOf<H>(value: unknown, schema: Schema | undefined, holding: H, reading: ValueReading<H>): BindEndpoint<H>[] {
  const out: BindEndpoint<H>[] = [];
  if (!schema) return out;
  const walk = (written: unknown, node: Schema | undefined, keys: Keys, held: H, depth: number): void => {
    if (!node || depth > 32) return;
    for (const { value, holding } of reading.options(written, held)) {
      if (isTaggedSentinel(value)) continue;
      const shape = readStructuralShapeSlot(node);
      const bind = shape?.entry?.bind;
      if (bind && isRecord(value)) {
        const composed = structuralShapeSchema(node)!;
        const member = (composed.properties as Record<string, unknown>)[bind.address];
        const addressDefault = defaultOf(member);
        for (const port of reading.options(value[bind.port], holding)) {
          for (const address of reading.options(value[bind.address], port.holding)) {
            out.push({
              keys,
              addressKey: bind.address,
              portKey: bind.port,
              port: port.value,
              address: address.value,
              addressDefault,
              holding: address.holding,
            });
          }
        }
        continue;
      }
      if (Array.isArray(value)) {
        const items = followed(node.items, schema);
        value.forEach((item, i) => walk(item, items, [...keys, i], holding, depth + 1));
        continue;
      }
      if (!isRecord(value)) continue;
      const properties = isRecord(node.properties) ? node.properties : {};
      for (const [key, child] of Object.entries(value)) {
        walk(child, followed(properties[key], schema), [...keys, key], holding, depth + 1);
      }
    }
  };
  for (const { value: root, holding: held } of reading.options(value, holding)) {
    if (!isRecord(root)) continue;
    for (const [key, member] of Object.entries(root)) {
      if (key === "kind" || key === "metadata") continue;
      walk(member, followed((schema.properties as Record<string, unknown> | undefined)?.[key], schema), [key], held, 0);
    }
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
export function writtenAddressOf(endpoint: BindEndpoint<unknown>): WrittenAddress {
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

/** The values at `path` beneath `holder`, one per option on the way, each with
 *  where it is: undefined where the path leads nowhere. */
export function heldValuesAt<H>(
  holder: unknown,
  path: readonly (string | number)[],
  holding: H,
  reading: ValueReading<H>,
): { readonly value: unknown; readonly holding: H }[] {
  let found = reading.options(holder, holding);
  for (const key of path) {
    found = found.flatMap(({ value, holding }) => {
      const next = typeof key === "number"
        ? (Array.isArray(value) ? value[key] : undefined)
        : isRecord(value) && !isTaggedSentinel(value) ? value[key] : undefined;
      return reading.options(next, holding);
    });
  }
  return [...found];
}

/**
 * The bind endpoints of resources, read through one registry: each resource's own
 * endpoint fields and the fields its templated kind forwards to one. A kind's
 * forwards are read once per reader.
 */
export class BindReader {
  private readonly forwards = new WeakMap<object, readonly ForwardedBind[]>();

  constructor(private readonly scope: BindScope) {}

  /** Every endpoint `manifest` holds, its kind spelled in the module `writtenIn` stamps. */
  endpointsOf(manifest: ResourceManifest, writtenIn: unknown = manifest.metadata): ReadBindEndpoint[] {
    if (typeof manifest.kind !== "string") return [];
    return this.heldEndpointsOf(manifest, manifest.kind, writtenIn, undefined, AS_WRITTEN).map((endpoint) => ({
      port: endpoint.port,
      address: endpoint.address,
      label: endpointLabel(endpoint.named, pathText),
      anchor: pathText(endpoint.anchor),
    }));
  }

  /**
   * Every endpoint `value` — a resource of `kind`, spelled in the module `writtenIn`
   * stamps — holds or forwards, once per option of a choice on the way to its port
   * and to its address, each held where `holding` and those options are.
   */
  heldEndpointsOf<H>(value: unknown, kind: string, writtenIn: unknown, holding: H, reading: ValueReading<H>): HeldBindEndpoint<H>[] {
    const definition = this.scope.definitionOf(kind, writtenIn);
    const out: HeldBindEndpoint<H>[] = heldBindEndpointsOf(value, this.scope.schemaOf(definition), holding, reading).map((endpoint) => ({
      port: endpoint.port,
      address: writtenAddressOf(endpoint),
      named: { keys: endpoint.keys },
      anchor: endpoint.address === undefined ? endpoint.keys : [...endpoint.keys, endpoint.addressKey],
      holding: endpoint.holding,
    }));
    for (const bind of definition ? this.forwardedBindsOf(definition) : []) {
      for (const port of heldValuesAt(value, bind.port, holding, reading)) {
        for (const address of this.addressIn(value, bind.address, port.holding, reading)) {
          out.push({
            port: port.value,
            address: address.read,
            named: { forwarded: bind.port.join("."), endpoint: bind.endpoint },
            anchor: address.anchor ?? bind.port,
            holding: address.holding,
          });
        }
      }
    }
    return out;
  }

  /** The `ports:` entries `value` — a resource of `kind` — feeds a child
   *  application through `x-telo-application-source`, each value once per option
   *  on the way to it. */
  heldFedPortsOf<H>(value: unknown, kind: string, writtenIn: unknown, holding: H, reading: ValueReading<H>): { readonly value: unknown; readonly holding: H }[] {
    const feeds = readApplicationSourceSlot(this.scope.schemaOf(this.scope.definitionOf(kind, writtenIn)))?.feeds.ports;
    if (!feeds) return [];
    return heldValuesAt(value, feeds, holding, reading).flatMap((fed) =>
      isRecord(fed.value) && !isTaggedSentinel(fed.value)
        ? Object.values(fed.value).flatMap((entry) => reading.options(entry, fed.holding))
        : [],
    );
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

  /** The address a forward reads, in the resource holding it, and the field it
   *  is written at — once per option on the way to it. */
  private addressIn<H>(
    value: unknown,
    address: ForwardedAddress,
    holding: H,
    reading: ValueReading<H>,
  ): { read: WrittenAddress; anchor?: readonly string[]; holding: H }[] {
    if (!("self" in address)) return [{ read: address, holding }];
    return heldValuesAt(value, address.self, holding, reading).map((found) =>
      found.value === undefined
        ? { read: address.default === undefined ? { unjudged: true } : { literal: address.default, unset: true }, holding: found.holding }
        : { read: addressValue(found.value), anchor: address.self, holding: found.holding },
    );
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
            endpoint: `${entryName}'s '${pathText(endpoint.keys)}'`,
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
  return bindReaderOver(definitions, aliases, aliasesByModule ?? new Map(), rootModules);
}

/** A reader over `definitions` and the alias scopes. */
export function bindReaderOver(
  definitions: DefinitionRegistry | undefined,
  aliases: AliasResolver | undefined,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: ReadonlySet<string>,
): BindReader {
  return new BindReader({
    definitionOf: (kind, writtenIn) =>
      definitions
        ? (definitionInScope(definitions, kind, writtenIn as { module?: unknown } | undefined, aliases, aliasesByModule) as
            | ResourceDefinition
            | undefined)
        : undefined,
    schemaOf: (definition) => definitions?.effectiveSchemaOf(definition) as Schema | undefined,
    resolveDef: definitions
      ? moduleScopedDefResolver<ResourceDefinition>(definitions, aliases, { aliasesByModule, rootModules })
      : () => undefined,
  });
}
