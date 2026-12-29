/**
 * The throws sites of a declaration: where it drives another (its step bodies
 * and reference slots, read over the configuration its controller receives),
 * its `returns` lists and its catch lists. Every throws question reads them —
 * a throw union, a scope list's denominator, catch-scope enclosure, a retry
 * policy, the catch ladder and the coverage checks — and this reading is the
 * one that finds them.
 *
 * A declaration is read once per reading: the sites of a value read again are
 * the ones found the first time. A kind's site summary is a fact of its
 * definition, computed once per distinct definition: a kind whose schemas
 * declare no driven slot and no outcome list holds no site, and a declaration
 * of it is never walked. A copy of a declaration — what a normalization made
 * of the declaration as written — is read as the declaration as written, its
 * sites placed on the copy by their keys.
 *
 * Browser-safe.
 */
import { appendConcreteKey, type ResourceDefinition } from "@telorun/sdk";
import type { OutcomeEntry } from "./catch-scope.js";
import { readCatchesFor } from "./catches-for-slot.js";
import { catchListContext, caughtCodeChains } from "./caught-member.js";
import { reportKeyCost } from "./cel-site-judgements.js";
import { configuredDefinition, controllerConfiguration } from "./controller-configuration.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import type { DefResolver } from "./extends-resolution.js";
import { reachOfSchema } from "./reference-reach.js";
import type { RefSlot } from "./ref-slot.js";
import { forEachDeclaredSlot, forEachDrivenSlot, type DrivenSlot } from "./schema-walk.js";

type Keys = readonly (string | number)[];

/** A `returns` list: its entries and where it is written. */
export interface ReturnsSite {
  readonly entries: OutcomeEntry[];
  readonly path: string;
  readonly keys: Keys;
}

/** A catch list — reported where the list is absent too — with the sibling
 *  holding its handler and the list's own schema. */
export interface CatchesSite {
  readonly entries: OutcomeEntry[];
  readonly path: string;
  readonly keys: Keys;
  /** The object holding the list. */
  readonly siblingData: Record<string, any>;
  readonly parentPath: string;
  readonly parentKeys: Keys;
  /** What `x-telo-catches-for` names: a sibling field, or `""` for everything
   *  the resource drives. */
  readonly catchesFor: string;
  readonly listSchema: Record<string, any>;
  /** The chains reaching every member the list's context marks
   *  `x-telo-caught-member: code` — what a proving `when:` compares. */
  readonly codeChains: string[][];
}

/** Every throws site of one declaration. */
export interface DeclarationSites {
  /** The configuration the declaration's controller receives: the
   *  declaration as written, or what its `base:` mappings build. */
  readonly data: unknown;
  /** An expression a mapping computes sits at or above a driven slot. */
  readonly computedAboveSlot: boolean;
  /** The module that wrote a reference or step list a mapping holds. */
  writerOf(value: unknown): string | undefined;
  readonly driven: readonly DrivenSlot[];
  readonly returns: readonly ReturnsSite[];
  readonly catches: readonly CatchesSite[];
}

/** What a kind's schemas can hold, read off its definition alone. */
export interface SiteSummary {
  /** The schema of its controller's configuration declares a slot a throws
   *  question reads: a step body, or a reference slot whose use may transfer
   *  control or whose target's throws surface through it — any slot at all
   *  where a mapping builds the configuration, since an expression it
   *  computes above one leaves what the resource drives unknown. */
  readonly drives: boolean;
  /** Its effective schema reaches an outcome list. */
  readonly outcomes: boolean;
  /** A `base:` mapping builds the configuration its controller receives;
   *  without one, the declaration is that configuration. */
  readonly mapped: boolean;
  /** The schema that configuration is read under. */
  readonly configuredSchema: Record<string, any> | undefined;
}

const NO_WRITER = (): undefined => undefined;

export class ThrowsSites {
  private readonly summaries = new Map<ResourceDefinition, SiteSummary>();
  /** By the declaration as written: its sites, per definition. */
  private readonly walked = new WeakMap<object, Map<ResourceDefinition, DeclarationSites>>();
  /** By a copy: the written declaration's sites placed on it, per definition. */
  private readonly placed = new WeakMap<object, Map<ResourceDefinition, DeclarationSites>>();
  /** By a copy whose sites were placed: the declaration as written. */
  private readonly copies = new WeakMap<object, object>();

  constructor(
    private readonly defs: DefinitionRegistry,
    private readonly resolveDef: DefResolver,
    /** Whether a throws question reads what a reference slot names. */
    private readonly readsSlot: (slot: RefSlot) => boolean,
    /** For a copy a normalization made, the declaration as written it was
     *  made of — absent for anything else. */
    private readonly writtenOf: (value: object) => object | undefined = () => undefined,
  ) {}

  /** What `definition`'s kind can hold, computed once per definition. */
  summaryOf(definition: ResourceDefinition): SiteSummary {
    let known = this.summaries.get(definition);
    if (!known) {
      const configured = configuredDefinition(definition, this.resolveDef);
      const configuredSchema = this.defs.effectiveSchemaOf(configured.definition);
      known = {
        drives: drivesThrough(configuredSchema, configured.mapped, this.readsSlot),
        outcomes: reachesOutcomeList(this.defs.effectiveSchemaOf(definition), new Set()),
        mapped: configured.mapped,
        configuredSchema,
      };
      this.summaries.set(definition, known);
    }
    return known;
  }

  /** Whether a declaration of `definition`'s kind holds no throws site. */
  holdsNone(definition: ResourceDefinition): boolean {
    const summary = this.summaryOf(definition);
    return !summary.drives && !summary.outcomes;
  }

  /** The throws sites of `value`, a declaration of `definition`'s kind. */
  of(value: object, definition: ResourceDefinition): DeclarationSites {
    if (this.holdsNone(definition)) return nothingIn(value);
    const known = this.walked.get(value)?.get(definition) ?? this.placed.get(value)?.get(definition);
    if (known) return known;
    const written = this.writtenOf(value);
    if (written === undefined || written === value) return this.walk(value, definition);
    const sites = this.place(this.walk(written, definition), value, definition);
    this.copies.set(value, written);
    let byDefinition = this.placed.get(value);
    if (!byDefinition) this.placed.set(value, (byDefinition = new Map()));
    byDefinition.set(definition, sites);
    return sites;
  }

  /** The declaration as written `value` is a copy of, when its sites were
   *  read as placed on it — absent for anything else. */
  writtenRead(value: object): object | undefined {
    return this.copies.get(value);
  }

  private walk(value: object, definition: ResourceDefinition): DeclarationSites {
    let byDefinition = this.walked.get(value);
    if (!byDefinition) this.walked.set(value, (byDefinition = new Map()));
    let known = byDefinition.get(definition);
    if (known) return known;
    const summary = this.summaryOf(definition);
    const driven: DrivenSlot[] = [];
    let data: unknown = value;
    let computedAboveSlot = false;
    let writerOf: (value: unknown) => string | undefined = NO_WRITER;
    if (summary.drives) {
      reportKeyCost({ kind: "site-walk", walk: "driven", declaration: value });
      let schema = summary.configuredSchema;
      if (summary.mapped) {
        const configured = this.configured(value, definition);
        ({ data, computedAboveSlot, writerOf, schema } = configured);
      }
      forEachDrivenSlot(schema, data, (site) => driven.push(site));
    }
    const returns: ReturnsSite[] = [];
    const catches: CatchesSite[] = [];
    if (summary.outcomes) {
      reportKeyCost({ kind: "site-walk", walk: "outcomes", declaration: value });
      walkSchemaData(this.defs.effectiveSchemaOf(definition), value, "", [], returns, catches, (listSchema) => this.codeChainsOf(listSchema));
    }
    known = { data, computedAboveSlot, writerOf, driven, returns, catches };
    byDefinition.set(definition, known);
    return known;
  }

  /** `sites`, found on the declaration as written, placed on `copy`: each
   *  read at its keys there. */
  private place(sites: DeclarationSites, copy: object, definition: ResourceDefinition): DeclarationSites {
    let data: unknown = copy;
    let computedAboveSlot = false;
    let writerOf: (value: unknown) => string | undefined = NO_WRITER;
    const driven: DrivenSlot[] = [];
    if (sites.driven.length > 0 || sites.computedAboveSlot) {
      if (this.summaryOf(definition).mapped) ({ data, computedAboveSlot, writerOf } = this.configured(copy, definition));
      for (const site of sites.driven) {
        const at = valueAt(data, site.keys);
        driven.push(site.kind === "step" ? { ...site, data: at as unknown[] } : { ...site, data: at });
      }
    }
    return {
      data,
      computedAboveSlot,
      writerOf,
      driven,
      returns: sites.returns.map((list) => ({ ...list, entries: entriesAt(copy, list.keys) })),
      catches: sites.catches.map((list) => {
        const siblingData = valueAt(copy, list.parentKeys) as Record<string, any>;
        return { ...list, siblingData, entries: entriesAt(copy, list.keys) };
      }),
    };
  }

  private readonly chains = new WeakMap<object, string[][]>();
  /** What a catch list's context compares, read once per list schema. */
  private codeChainsOf(listSchema: Record<string, any>): string[][] {
    let known = this.chains.get(listSchema);
    if (!known) this.chains.set(listSchema, (known = caughtCodeChains(catchListContext(listSchema))));
    return known;
  }

  private configured(value: object, definition: ResourceDefinition) {
    return controllerConfiguration(value, definition, this.resolveDef, (def) => this.defs.effectiveSchemaOf(def));
  }
}

/** Whether `schema` declares a slot {@link SiteSummary.drives} names. */
function drivesThrough(schema: Record<string, any> | undefined, mapped: boolean, readsSlot: (slot: RefSlot) => boolean): boolean {
  if (!schema || !reachOfSchema(schema).drives) return false;
  if (mapped) return true;
  let drives = false;
  forEachDeclaredSlot(schema, (declared) => {
    if (declared.kind === "step" || declared.slots.some(readsSlot)) drives = true;
  });
  return drives;
}

function nothingIn(value: object): DeclarationSites {
  return { data: value, computedAboveSlot: false, writerOf: NO_WRITER, driven: [], returns: [], catches: [] };
}

/** The value at `keys` beneath `root`. */
export function valueAt(root: unknown, keys: Keys): unknown {
  let at = root;
  for (const key of keys) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at;
}

function entriesAt(root: unknown, keys: Keys): OutcomeEntry[] {
  const at = valueAt(root, keys);
  return Array.isArray(at) ? (at as OutcomeEntry[]) : [];
}

/** Whether a walk of {@link walkSchemaData} under `schema` can report a list:
 *  an `x-telo-outcome-list` reached through `properties` and `items` — a
 *  `returns` list, or a catch list naming what it renders. */
function reachesOutcomeList(schema: unknown, seen: Set<object>): boolean {
  if (!schema || typeof schema !== "object" || seen.has(schema)) return false;
  const node = schema as Record<string, any>;
  if (node["x-telo-outcome-list"] === "returns") return true;
  seen.add(node);
  if (node.properties && typeof node.properties === "object") {
    for (const property of Object.values(node.properties as Record<string, any>)) {
      const outcome = property?.["x-telo-outcome-list"];
      if (outcome === "returns") return true;
      if (outcome) {
        if (readCatchesFor(property)?.slot !== undefined) return true;
        continue;
      }
      if (reachesOutcomeList(property, seen)) return true;
    }
  }
  return reachesOutcomeList(node.items, seen);
}

/** A kind's schema and a resource in tandem: every array the schema annotates
 *  `x-telo-outcome-list` — a `returns` list present, and a catch list, present
 *  or not, with the sibling its `x-telo-catches-for` names (the EMPTY pointer
 *  for a scope list). */
function walkSchemaData(
  schema: Record<string, any> | undefined,
  data: unknown,
  path: string,
  keys: (string | number)[],
  returns: ReturnsSite[],
  catches: CatchesSite[],
  codeChainsOf: (listSchema: Record<string, any>) => string[][],
): void {
  if (!schema || typeof schema !== "object") return;

  const outcomeKind = schema["x-telo-outcome-list"] as "returns" | "catches" | undefined;
  if (outcomeKind && Array.isArray(data)) {
    // A top-level outcome list has no sibling to read; never occurs in practice.
    if (outcomeKind === "returns") returns.push({ entries: data as OutcomeEntry[], path, keys });
    return;
  }

  if (schema.properties && typeof data === "object" && data !== null && !Array.isArray(data)) {
    const dataObj = data as Record<string, unknown>;
    for (const [key, propSchema] of Object.entries(schema.properties as Record<string, any>)) {
      const nextPath = appendConcreteKey(path, key);
      const nextKeys = [...keys, key];
      const child = dataObj[key];
      const outcome = propSchema["x-telo-outcome-list"] as "returns" | "catches" | undefined;
      if (outcome) {
        const entries = Array.isArray(child) ? (child as OutcomeEntry[]) : [];
        if (outcome === "returns") {
          // Only present arrays — a missing `returns` is the schema's to report.
          if (Array.isArray(child)) returns.push({ entries, path: nextPath, keys: nextKeys });
        } else {
          const catchesFor = readCatchesFor(propSchema)?.slot;
          // The EMPTY pointer names the resource the list is written on, so the
          // test is presence, never truthiness. Reported even when absent, so a
          // site whose union is non-empty but whose list is missing is judged.
          if (catchesFor !== undefined) {
            catches.push({
              entries,
              path: nextPath,
              keys: nextKeys,
              siblingData: dataObj,
              parentPath: path,
              parentKeys: keys,
              catchesFor,
              listSchema: propSchema,
              codeChains: codeChainsOf(propSchema),
            });
          }
        }
        continue;
      }
      if (child !== undefined) walkSchemaData(propSchema, child, nextPath, nextKeys, returns, catches, codeChainsOf);
    }
  }

  if (schema.items && Array.isArray(data)) {
    for (const [i, item] of data.entries()) {
      walkSchemaData(schema.items, item, `${path}[${i}]`, [...keys, i], returns, catches, codeChainsOf);
    }
  }
}
