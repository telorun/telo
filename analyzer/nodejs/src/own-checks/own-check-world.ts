/**
 * The world a declaration's own checks read — registries, requests, what the
 * configuration decides of the declaring module's inputs — and the finding
 * and creation shapes those checks hand back.
 */
import { AliasResolver } from "../alias-resolver.js";
import { type AnalysisDiagnostic, type AnalysisOptions } from "../types.js";
import { type BoundaryFill } from "../schema-carve.js";
import { type CelFactMaps } from "../cel-judge.js";
import { type DeclarationRequests } from "../declaration-requests.js";
import { type DeclaredDefinitionScope } from "../declared-definition.js";
import { DefinitionRegistry } from "../definition-registry.js";
import { type InputNarrowing } from "../kernel-globals.js";
import { type LibraryDeclarations } from "../library-declarations.js";
import { type ProjectionScope } from "../schema-projection.js";
import { type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { type ScopedImportReading } from "../scoped-import-index.js";
import { type ShapeAwareValidator } from "../validate-value-schema.js";
import { type ValueSchemaHost } from "../value-schema-slot.js";
/** What a declaration's own checks read: the registries, the declarations
 *  named through requests, and what the configuration decides of the declaring
 *  module's inputs. */
export interface OwnCheckWorld {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: Set<string>;
  readonly libraries: LibraryDeclarations | undefined;
  /** The names a CEL call's receiver may be, per declaring module. */
  readonly moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>;
  /** What each expression was typed as, by the key judging it. */
  readonly celFacts: CelFactMaps;
  /** Each imported library's full documents. */
  readonly moduleDocuments: NonNullable<AnalysisOptions["moduleDocuments"]>;
  /** The child applications the loader followed, by declaring file and source. */
  readonly applicationSources: NonNullable<AnalysisOptions["applicationSources"]>;
  /** Which definition a declaration's own checks read. */
  readonly declaredScope: DeclaredDefinitionScope;
  readonly validationSchemaFor: (definition: ResourceDefinition) => Record<string, any>;
  readonly projectionScope: ProjectionScope;
  readonly narrowing: InputNarrowing | undefined;
  readonly validator: ShapeAwareValidator;
  readonly valueSchemaHost: ValueSchemaHost;
  readonly types: DeclarationRequests;
  /** The names a declaration writes and its steps', judged. */
  readonly identifierNames: (m: ResourceManifest) => OwnFinding[];
  /** The documents of the libraries the module documents carry, whose text keys
   *  are judged with them. */
  readonly libraryModules: ReadonlySet<string>;
  /** Every file declaring something in `module`. */
  readonly moduleFiles: (module: string | undefined) => ReadonlySet<string>;
  /** The scoped `Telo.Import` a kind's alias names, which names no module: its
   *  place, or — where which one is present varies — the alias, decided where
   *  the finding is emitted. */
  readonly scopedImportNamed: (m: ResourceManifest) => ScopedImportReading | undefined;
  /** `m` as written, where it is the root of what a key judges. */
  readonly rawOf: (m: ResourceManifest) => ResourceManifest | undefined;
  /** Every declaration a key judges, where `m` is the root of what it judges. */
  readonly groupOf: (m: ResourceManifest) => readonly ResourceManifest[] | undefined;
  /** A sub-verdict's position: the declaration is held to the shape its
   *  reference names there, and to nothing else. */
  readonly focus?: { readonly ref: string; readonly at: readonly (string | number)[] };
  /** How a key's door fills `m`'s defaults, where it stands boundaries in. */
  readonly creation?: (m: ResourceManifest) => OwnCreation | undefined;
}

/** How the walk filling a declaration's defaults meets the boundaries a key's
 *  door stands in. */
export interface OwnCreation {
  /** What a sub-verdict's holder filled at its position before reaching it;
   *  `way`, where its door holds nothing of the position, which the holder
   *  filled whole: the way to it is written empty first. */
  readonly prefill?: { readonly at: readonly (string | number)[]; readonly fill: BoundaryFill; readonly way?: boolean };
  /** Only what the walk reaches is asked for: nothing is validated. */
  readonly discover: boolean;
  /** `prepare`, each boundary's fill written where the walk reaches its stand-in. */
  filling<T>(prepare: () => T): T;
  /** Told the schema the value was filled against, as handed and as filled. */
  prepared(schema: Record<string, any>, handed: unknown, filled: unknown): void;
}

/** One own-check finding and the place its check judged: where a keyword is
 *  evaluated — a missing member's parent for `required` — else its own. */
export interface OwnFinding {
  readonly diagnostic: AnalysisDiagnostic;
  readonly judgedAt: string;
}
