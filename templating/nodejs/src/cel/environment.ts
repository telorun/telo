/**
 * The two environments, now built on `@telorun/cel`.
 *
 * **The dialect is no longer declared here.** Telo's 68 functions and their 87 signatures
 * ship inside the engine as data plus implementations, registered through the very
 * `registerFunction` a host uses, so this package no longer carries a catalog table of its
 * own: `registerFunctionCatalog` is what the dialect IS, and `functionCatalog()` is the one
 * listing surface `telo cel functions` reads. What is left here is the pair of environments
 * and the host handlers — the only part that was ever this package's.
 *
 * A second engine reproduces the two separately, so they stay named separately:
 * `buildCelLanguageEnvironment()` is CEL under Telo's options and nothing else, and
 * `buildCelEnvironment(handlers?)` is the dialect built on it.
 */
import catalogPlaceholders from "./catalog-placeholders.json" with { type: "json" };
import dialectSuppliedLibraries from "./dialect-supplied-libraries.json" with { type: "json" };
import {
  CelEnvironment,
  functionCatalog,
  registerFunctionCatalog,
  type CelCatalogHandlers,
  type SuppliedLibraries,
} from "@telorun/cel";
import { plainSchemaOfValue } from "@telorun/sdk";
import { registerValueTypes } from "./value-types.js";

/** The functions a host answers for — the engine's seam, re-exported so a consumer
 *  naming it does not have to name the engine — less `plainSchema`, which Telo's own
 *  definition answers unless the host supplies another. */
export type CelHandlers = Omit<CelCatalogHandlers, "plainSchema"> & Partial<Pick<CelCatalogHandlers, "plainSchema">>;

const stub = (name: string) => () => {
  throw new Error(
    `${name}() is not available in this environment. ` +
      `Construct StaticAnalyzer or Loader with celHandlers to enable it.`,
  );
};

/**
 * The handlers every Telo host supplies alike, so this package installs them unless a host
 * replaces one: `plainSchema` is the SDK's plain form of a schema, read from the value-type
 * entries, and reaches no platform facility.
 */
const TELO_HANDLERS: Pick<CelCatalogHandlers, "plainSchema"> = {
  plainSchema: (schema) => plainSchemaOfValue(schema) as ReturnType<CelCatalogHandlers["plainSchema"]>,
};

/**
 * What a host-backed function does where the host supplied nothing.
 *
 * The engine's own answer for a missing handler is the `unbound_function` error VALUE,
 * naming the function — which is what an analyzer wants, since it never evaluates. These
 * throw instead, keeping the message this package has always produced for a caller that
 * built an analyzer-only environment and then evaluated through it.
 */
const STUB_HANDLERS: Omit<CelHandlers, "plainSchema"> = {
  sha256: stub("sha256"),
  md5: stub("md5"),
  sha1: stub("sha1"),
  sha512: stub("sha512"),
  hmac: stub("hmac"),
  base64Encode: stub("base64Encode"),
  base64Decode: stub("base64Decode"),
  json: stub("json"),
  joinPath: stub("joinPath"),
};

/**
 * cel-go defaults HomogeneousAggregateLiterals OFF: heterogeneous list/map literals unify
 * to `dyn` rather than erroring, which is what a manifest needs (`request`, rows, …).
 * `unlistedVariablesAreDyn` is on because a host types only part of what a site may read,
 * and optional types are on because the manifest surface uses them.
 */
const ENVIRONMENT_OPTIONS = {
  unlistedVariablesAreDyn: true,
  enableOptionalTypes: true,
  homogeneousAggregateLiterals: false,
} as const;

/**
 * The bare CEL language under Telo's options: the standard library and nothing else — no
 * catalog, no `Stream`. The dialect is built on it, and the language conformance vectors
 * run against it.
 */
export function buildCelLanguageEnvironment(): CelEnvironment {
  return new CelEnvironment(ENVIRONMENT_OPTIONS);
}

/**
 * Every function the LANGUAGE declares, for documentation that must tell the language and
 * the dialect apart. Subtracting by signature text does not work — a declared `list` is
 * normalized — so the base set is asked for directly.
 */
export function celBuiltinFunctions(): ReturnType<CelEnvironment["definitions"]>["functions"] {
  return buildCelLanguageEnvironment().definitions().functions;
}

/**
 * The expressions Telo supplies for the catalog's named placeholders — `_now` is the
 * manifest's `clock.now` — so a deprecated clock function's replacement names Telo's root.
 * Data, read in place by both templating twins and the CEL conformance gate.
 */
export const CATALOG_PLACEHOLDERS: Readonly<Record<string, string>> = catalogPlaceholders;

/**
 * The catalog libraries Telo's dialect answers itself, under every host, in the
 * `{ name: version }` form of `Telo.CelEnvironment.libraries`: their functions need no
 * running host, so an expression evaluated before boot may call them. Data, read in place
 * by both templating twins; `buildCelEnvironment` installs a real handler for each member.
 */
export const DIALECT_SUPPLIED_LIBRARIES: SuppliedLibraries = dialectSuppliedLibraries;

/** Telo's dialect: the language, the function catalog (its `plainSchema` handler the SDK's
 *  unless `handlers` replaces it), every value type's CEL face, and the live `Stream` type. */
export function buildCelEnvironment(handlers: Partial<CelHandlers> = {}): CelEnvironment {
  const environment = buildCelLanguageEnvironment();
  registerFunctionCatalog(environment, {
    handlers: { ...STUB_HANDLERS, ...TELO_HANDLERS, ...handlers },
    placeholders: CATALOG_PLACEHOLDERS,
  });
  registerValueTypes(environment);
  // A live handle: `dyn` underneath with no conversion and no member, so reading anything
  // off one is refused at check. It needs no constructor — identity by class is what the
  // engine replaced, and at runtime a stream is whatever the producer handed over.
  return environment.registerType({ name: "Stream", base: "dyn" });
}

/** The dialect's functions as the one listing surface answers them. */
export function celFunctionCatalog(): ReturnType<typeof functionCatalog> {
  return functionCatalog({ placeholders: CATALOG_PLACEHOLDERS });
}
