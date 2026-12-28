import {
  durationMs,
  encodeTypedFrame,
  InvokeError,
  isParameterizedSql,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { isCacheStore } from "@telorun/cache";
import { createHash, randomUUID } from "node:crypto";
import { claimCacheName } from "./cache-name-claims.js";
import type { DatasetDimension, DatasetMeasure, DatasetSettings, WrittenFilter } from "./dataset-contract.js";
import { assertMeasureBasis, isMeasure, type MeasureDeclaration } from "./measure-declaration.js";
import { isTime, modelField, modelSchema } from "./model-fields.js";
import { AnswerWrites } from "./store-wait.js";

/** The fields every kind extending `SemanticLayer.Dataset` has. */
export interface DatasetResource {
  kind?: string;
  metadata: { name: string };
  model: unknown;
  timeDimension?: string | null;
  dimensions: Record<string, { field?: unknown; parent?: string | null }>;
  measures: Record<string, unknown>;
  restriction?: unknown;
  limits?: { rows?: unknown; timeBuckets?: unknown; dimensions?: unknown; measures?: unknown; duration?: unknown };
  cache?: { store: unknown; ttl: unknown; name?: string | null } | null;
}

/** A dataset's declaration, read once. */
export interface DeclaredDataset {
  settings: DatasetSettings;
  /** What the source calls each dimension: a name, or an expression of the source's language. */
  dimensionFields: Readonly<Record<string, unknown>>;
  measures: Readonly<Record<string, MeasureDeclaration>>;
  restriction(principal: Readonly<Record<string, unknown>> | null): readonly WrittenFilter[];
  /** What the dataset's `init()` returns: the claim on its `cache.name`, and the end of its writes to the cache. */
  init: NonNullable<ResourceInstance["init"]>;
}

export const LIMITS = { rows: 10_000, timeBuckets: 1_000, dimensions: 8, measures: 20 } as const;
const DEFAULT_DURATION_MS = 30_000;

/**
 * Reads the declaration of a dataset: the one place its fields are judged, defaulted and given
 * an identity in its cache, so no backend repeats it. `source` is what tells where the records
 * come from, as far as the declaration says it.
 */
export function declareDataset(resource: DatasetResource, ctx: ResourceContext, source: unknown): DeclaredDataset {
  const owner = `${resource.kind ?? "Dataset"} "${resource.metadata.name}"`;
  const model = modelSchema(resource.model, ctx, owner);
  const dimensions: Record<string, DatasetDimension> = {};
  for (const [name, { parent }] of Object.entries(resource.dimensions)) {
    dimensions[name] = { ...modelField(model, name, ctx, owner), ...(parent == null ? {} : { parent }) };
  }
  const isTimeDimension = (name: string) => Object.hasOwn(dimensions, name) && isTime(dimensions[name]);

  const measures: Record<string, MeasureDeclaration> = {};
  for (const [name, slot] of Object.entries(resource.measures)) {
    measures[name] = ctx.resolveRef(slot, isMeasure, () => `${owner}: 'measures.${name}'`, "SemanticLayer.Measure").measure();
  }
  assertMeasureBasis(measures, isTimeDimension, owner);
  if (resource.timeDimension != null && !isTimeDimension(resource.timeDimension)) {
    throw new InvokeError(
      "ERR_SEMANTIC_LAYER_TIME_DIMENSION_INVALID",
      `${owner}: 'timeDimension' names '${resource.timeDimension}', which is no dimension holding a date or time.`,
    );
  }

  const dimensionFields = Object.fromEntries(
    Object.entries(resource.dimensions).map(([name, { field }]) => [name, field == null ? name : (ctx.expandValue(field, {}) as unknown)]),
  );

  const limit = (name: keyof typeof LIMITS) => Number(resource.limits?.[name] ?? LIMITS[name]);
  const limits = {
    rows: limit("rows"),
    timeBuckets: limit("timeBuckets"),
    dimensions: limit("dimensions"),
    measures: limit("measures"),
    durationMs: durationMs(resource.limits?.duration) ?? DEFAULT_DURATION_MS,
  };

  const store =
    resource.cache == null
      ? undefined
      : ctx.resolveRef(resource.cache.store, isCacheStore, () => `${owner}: 'cache.store'`, "Cache.Store");
  const writes = store && new AnswerWrites(store, durationMs(resource.cache!.ttl) ?? 0, ctx.clock, ctx.log);
  const cacheName = resource.cache?.name ?? undefined;
  const settings: DatasetSettings = {
    name: resource.metadata.name,
    ...(resource.timeDimension == null ? {} : { timeDimension: resource.timeDimension }),
    dimensions,
    measures: Object.fromEntries(
      Object.entries(measures).map(([name, declaration]) => [name, { ...modelField(model, name, ctx, owner), ...computedOf(declaration) }]),
    ),
    limits,
    ...(writes && {
      cache: {
        store,
        keep: (key: string, answer: string) => writes.keep(key, answer),
        identity:
          cacheName === undefined
            ? `instance ${randomUUID()}`
            : `name ${cacheName} ${declarationDigest({
                kind: resource.kind,
                model,
                timeDimension: resource.timeDimension,
                dimensions,
                dimensionFields,
                measures,
                limits,
                source,
              })}`,
      },
    }),
  };

  return {
    settings,
    dimensionFields,
    measures,
    restriction(principal) {
      if (resource.restriction == null) return [];
      const filters: unknown = ctx.expandValue(resource.restriction, { principal });
      if (Array.isArray(filters)) return filters as WrittenFilter[];
      throw new InvokeError("ERR_INVALID_VALUE", `${owner}: 'restriction' answered no list of filters.`);
    },
    init(initCtx) {
      if (!writes) return undefined;
      const claimed = initCtx.effect("dataset cache name", async () => ({
        result: undefined,
        ...(cacheName === undefined ? {} : { inverse: claimCacheName(store!, cacheName, settings, owner) }),
      }));
      return claimed.effect("dataset cache writes", async () => ({ result: undefined, inverse: () => writes.settled() }));
    },
  };
}

function computedOf(declaration: MeasureDeclaration) {
  const format = declaration.format ? { format: declaration.format } : {};
  if (declaration.computed === "ratio") {
    return { computed: "ratio" as const, numerator: declaration.numerator, denominator: declaration.denominator, ...format };
  }
  if (declaration.computed === "cumulative") {
    return { computed: "cumulative" as const, measure: declaration.measure, over: declaration.over, ...format };
  }
  return { computed: "source" as const, empty: declaration.empty, ...format };
}

/** What a declaration says, so that answers of two versions of it never mix during a deploy. */
function declarationDigest(declaration: unknown): string {
  return createHash("sha256").update(encodeTypedFrame(plainOf(declaration))).digest("base64url");
}

/** A declaration as plain data, its keys in one order; an expression is its text and values. */
function plainOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plainOf);
  if (isParameterizedSql(value)) return { fragments: value.fragments, values: value.values.map(plainOf) };
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value ?? null;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, member]) => member !== undefined && typeof member !== "function")
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([key, member]) => [key, plainOf(member)]),
  );
}
