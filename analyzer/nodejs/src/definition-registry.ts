import type { NamedShapeLookup } from "./eval-paths.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { KERNEL_BUILTINS } from "./builtins.js";
import type { CelEnvironmentShape } from "./cel-environment-document.js";
import { type KindResolver } from "./module-alias-scope.js";
import { type DeclaredReach } from "./declared-reach.js";
import { type ConditionedReachSite, type ReachPosition, type ReachSite } from "./reach-sites.js";
import { type SchemaValidationOutcome } from "./schema-validation.js";
import { type UnionPlan } from "./schema-findings-judge.js";
import type { StandIns } from "./stand-in-findings.js";
import type { OwnValuePositions } from "./value-depth.js";
import { DefinitionAncestry, type EffectiveKind } from "./definition-ancestry.js";
import { DefinitionKindMap } from "./definition-kind-map.js";
import {
  DefinitionReferenceReach,
  observeVaryingShapeCopyReads,
  reportVaryingShapeCopyRead,
  type ReachDecision,
  type VaryingShapeClasses,
} from "./definition-reference-reach.js";
import { DefinitionSchemaStore, type StandInCompile } from "./definition-schema-store.js";
import type { SharedValidators } from "./shared-validators.js";
import { WrittenModules } from "./written-schema-id.js";

export { observeVaryingShapeCopyReads, reportVaryingShapeCopyRead };
export type { EffectiveKind, ReachDecision, VaryingShapeClasses };

/** The registry's reads: every member but validation and compiling. A relation
 *  reader holds this view alone; what it compares it declares. */
export type DefinitionLookup = Omit<
  DefinitionRegistry,
  "validateWithRefs" | "validateAtPointer" | "validateResourceConfig" | "schemaCompileError" | "validatesAgainst" | "withStandInCompiler"
>;

/** Pure kind → ResourceDefinition map. No controller loading, no lifecycle.
 *
 *  A facade over four parts: the registered definitions (`definition-kind-map.ts`),
 *  their ancestry (`definition-ancestry.ts`), the schema stores
 *  (`definition-schema-store.ts`) and the reference reach
 *  (`definition-reference-reach.ts`). Every method delegates. */
export class DefinitionRegistry {
  private readonly kindMap = new DefinitionKindMap();
  private readonly ancestry = new DefinitionAncestry(this.kindMap);
  private readonly schemas: DefinitionSchemaStore;
  private readonly reach: DefinitionReferenceReach;

  /** `validators` are shared with the other registries given them. */
  constructor(validators?: SharedValidators) {
    this.schemas = new DefinitionSchemaStore(this.kindMap, this.ancestry, (change) => this.reach.shapesChanged(change), validators);
    this.reach = new DefinitionReferenceReach(this.kindMap, this.ancestry, this.schemas);
    // The built-ins are this package's own constants, meta-validated once by
    // their test rather than on every registry, where validating them was a
    // third of a registry's cost.
    for (const def of KERNEL_BUILTINS) this.add(def, true);
  }

  register(definition: ResourceDefinition, written?: object, kinds?: ResourceDefinition): void {
    this.add(definition, false);
    this.kindMap.recordRegistration(definition, written, kinds);
  }

  documentOf(definition: ResourceDefinition): ResourceDefinition {
    return this.kindMap.documentOf(definition);
  }

  withCanonicalKinds<T extends { metadata?: unknown }>(written: T): T {
    return this.kindMap.withCanonicalKinds(written);
  }

  registeredSchemaOf(kind: { metadata?: unknown }): Record<string, any> | undefined {
    return this.kindMap.registeredSchemaOf(kind);
  }

  /** Bumped by every registration, a re-registration of a kind included: what
   *  a reader memoizing over the registered definitions keys on. */
  get generation(): number {
    return this.kindMap.generation;
  }

  /** `trustedSchema` skips meta-validating the schema — only for the built-ins,
   *  whose validity a test asserts once. */
  private add(definition: ResourceDefinition, trustedSchema: boolean): void {
    const { name, module: mod } = definition.metadata;
    const key = this.kindMap.store(definition);
    // What a kind means along `extends` depends on its parent — possibly
    // registered after this child — so it recomputes lazily against the
    // now-larger def set.
    this.ancestry.clearDerivedAnswers();
    this.reach.clearReaches();
    this.ancestry.indexDefinition(definition, key);
    this.kindMap.registerBuiltinIdentity(definition);
    this.kindMap.setTrusted(key, trustedSchema);
    // A kind's id addresses what its descendants mean as much as itself.
    this.schemas.releaseKindSchemas([key, ...this.ancestry.descendantKeys(key)]);
    if (mod && (definition.schema || definition.extends)) {
      this.kindMap.claimKindSchemaId(
        mod,
        name as string,
        key,
        (id) => this.schemas.isRegisteredSchemaId(id),
        (id) => this.schemas.isSharedSchemaHeld(id),
      );
    }
  }

  registerModuleIdentity(namespace: string | null, moduleName: string): void {
    this.kindMap.registerModuleIdentity(namespace, moduleName);
  }

  /** Records the name the module identity `identity` carries (`module-identity.ts`). */
  registerModuleName(identity: string, name: string): void {
    this.moduleNames.set(identity, name);
  }

  /** The name reader: the name module identity `identity` carries — the
   *  identity itself when the registry recorded none, which no other module of
   *  its graph shares. */
  moduleNameOf(identity: string): string {
    return this.moduleNames.get(identity) ?? identity;
  }
  private readonly moduleNames = new Map<string, string>();

  /** Records what an import-anchored refusal of a defect written in each file
   *  adds (`upgradeClausesOf`), keyed by file source. */
  registerUpgradeClauses(clauses: ReadonlyMap<string, string>): void {
    for (const [file, clause] of clauses) this.upgradeClauses.set(file, clause);
  }

  /** The clause {@link registerUpgradeClauses} recorded for `file`; empty for
   *  any other file. */
  upgradeClauseAt(file: string): string {
    return this.upgradeClauses.get(file) ?? "";
  }
  private readonly upgradeClauses = new Map<string, string>();

  /** What a written canonical id names from each module of a registered graph. */
  readonly writtenModules = new WrittenModules();

  registerEnvironment(environment: CelEnvironmentShape): void {
    this.kindMap.registerEnvironment(environment);
  }

  environment(name: string): CelEnvironmentShape | undefined {
    return this.kindMap.environment(name);
  }

  environments(): Iterable<CelEnvironmentShape> {
    return this.kindMap.environments();
  }

  /** The schema each named shape was first registered with: one a load analysed
   *  after it registers again differs. */
  private readonly shapesTaken = new Map<string, Record<string, any>>();

  shapeTaken(id: string): Record<string, any> | undefined {
    return this.shapesTaken.get(id);
  }

  registerNamedTypeSchema(id: string, schema: Record<string, any>): boolean {
    if (!this.shapesTaken.has(id)) this.shapesTaken.set(id, schema);
    return this.schemas.registerNamedTypeSchema(id, schema);
  }

  namedShapeAt(
    ref: string,
    module: string | undefined,
    scope: KindResolver | undefined,
  ): { schema: Record<string, any>; module: string } | undefined {
    return this.schemas.namedShapeAt(ref, module, scope);
  }

  claimsSchemaId(id: string): boolean {
    return this.kindMap.claimsSchemaId(id);
  }

  announceNamedShape(id: string, schema: Record<string, any>): void {
    this.schemas.announceNamedShape(id, schema);
  }

  openShapeLayer(shared: (id: string) => boolean): void {
    this.schemas.openShapeLayer(shared);
  }

  closeShapeLayer(): void {
    this.schemas.closeShapeLayer();
  }

  withKeptShapeLayer<T>(token: object, shared: (id: string) => boolean, prepare: () => void, body: () => T): T {
    return this.schemas.withKeptShapeLayer(token, shared, prepare, body);
  }

  withholdShapes(ids: Iterable<string>): void {
    this.schemas.withholdShapes(ids);
  }

  releaseWithheldShapes(): void {
    this.schemas.releaseWithheldShapes();
  }

  /** Whether `id` is a shape some configuration varies, while one is withheld. */
  isWithheldShape(id: string): boolean {
    return this.schemas.isWithheldShape(id);
  }

  /** The open named-shape layer, by identity: a reading cached while it is
   *  open answers within it alone. */
  get shapeLayerIdentity(): object | undefined {
    return this.schemas.shapeLayerIdentity;
  }

  sharedNamedShapeIds(): ReadonlySet<string> {
    return this.schemas.sharedNamedShapeIds();
  }

  /** Every named shape the shared registry holds, as it stands: what a later
   *  registration replaces stays as it was read here. */
  namedShapesHeld(): ReadonlyMap<string, unknown> {
    return new Map([...this.schemas.sharedNamedShapeIds()].map((id) => [id, this.schemaForId(id)]));
  }

  withUnionPlan<T>(plan: UnionPlan, body: () => T): T {
    return this.schemas.withUnionPlan(plan, body);
  }

  hasSchemaId(id: string): boolean {
    return this.schemas.hasSchemaId(id);
  }

  /** {@link schemaForId} as the named-shape lookup every eval-site walk takes. */
  readonly shapeLookup: NamedShapeLookup = (id) => this.schemaForId(id);

  private readonly derivedShapeIds = new Set<string>();

  /** Registers a derived named shape — what a `Telo.Type` kind's synthesizing
   *  root computes for one declaration — as {@link registerNamedTypeSchema}
   *  does, and answers it through {@link derivedShapeLookup}. */
  registerDerivedShape(id: string, schema: Record<string, any>): boolean {
    const registered = this.registerNamedTypeSchema(id, schema);
    if (registered) this.derivedShapeIds.add(id);
    return registered;
  }

  /** The derived named shapes {@link registerDerivedShape} registered, by id;
   *  any other id answers nothing. */
  readonly derivedShapeLookup: NamedShapeLookup = (id) =>
    this.derivedShapeIds.has(id) ? this.schemaForId(id) : undefined;

  schemaForId(id: string): Record<string, any> | undefined {
    return this.schemas.schemaForId(id);
  }

  /** How many compiled validators this registry keeps. */
  keptValidatorCount(): number {
    return this.schemas.keptValidatorCount();
  }

  validateWithRefs(data: unknown, schema: Record<string, any>, standIns?: StandIns): SchemaValidationOutcome<string> {
    return this.schemas.validateWithRefs(data, schema, standIns);
  }

  validateAtPointer(
    data: unknown,
    document: Record<string, any>,
    keys: readonly string[],
    standIns?: StandIns,
  ): SchemaValidationOutcome<string> {
    return this.schemas.validateAtPointer(data, document, keys, standIns);
  }

  validateResourceConfig(
    data: unknown,
    schema: Record<string, any>,
    standIns?: StandIns,
    ownValues?: OwnValuePositions,
  ): SchemaValidationOutcome {
    return this.schemas.validateResourceConfig(data, schema, standIns, ownValues);
  }

  schemaCompileError(schema: Record<string, any>): string | undefined {
    return this.schemas.schemaCompileError(schema);
  }

  validatesAgainst(schema: Record<string, any>): boolean {
    return this.schemas.validatesAgainst(schema);
  }

  withStandInCompiler<T>(
    standIns: ReadonlyMap<string, Record<string, any>>,
    body: (compile: StandInCompile) => T,
  ): T {
    return this.schemas.withStandInCompiler(standIns, body);
  }

  resolveRef(xTeloRef: string): string | undefined {
    return this.kindMap.resolveRef(xTeloRef);
  }

  resolve(kind: string): ResourceDefinition | undefined {
    return this.kindMap.resolve(kind);
  }

  effectiveKind(kind: string): EffectiveKind | undefined {
    return this.ancestry.effectiveKind(kind);
  }

  effectiveKindOf(definition: ResourceDefinition | undefined): EffectiveKind | undefined {
    return this.ancestry.effectiveKindOf(definition);
  }

  effectiveSchema(kind: string): Record<string, unknown> | undefined {
    return this.ancestry.effectiveSchema(kind);
  }

  effectiveSchemaOf(definition: ResourceDefinition | undefined): Record<string, unknown> | undefined {
    return this.ancestry.effectiveSchemaOf(definition);
  }

  referenceSites(
    resource: ResourceManifest,
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
    data: unknown = resource,
    configured?: NamedShapeLookup,
  ): ReachSite[] {
    return this.reach.referenceSites(resource, aliases, aliasesByModule, data, configured);
  }

  shownReferenceSites(
    resource: ResourceManifest,
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
  ): ReachSite[] {
    return this.reach.shownReferenceSites(resource, aliases, aliasesByModule);
  }

  conditionedReferenceSites<C>(
    resource: ResourceManifest,
    varying: VaryingShapeClasses<C>,
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
    data: unknown = resource,
  ): ConditionedReachSite<C>[] {
    return this.reach.conditionedReferenceSites(resource, varying, aliases, aliasesByModule, data);
  }

  withDecidedReach<T, C>(varying: VaryingShapeClasses<C>, decide: ReachDecision<C>, body: () => T, holds?: (condition: C) => boolean): T {
    return this.reach.withDecidedReach(varying, decide, body, holds);
  }

  withConditionedReach<T, C>(varying: VaryingShapeClasses<C>, body: () => T): T {
    return this.reach.withConditionedReach(varying, body);
  }

  referencePositions(
    resource: ResourceManifest,
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
    data: unknown = resource,
    configured?: NamedShapeLookup,
  ): ReachPosition[] {
    return this.reach.referencePositions(resource, aliases, aliasesByModule, data, configured);
  }

  /** Whether `resource`'s kind reaches a named shape `configured` answers
   *  apart from this registry. */
  kindReadsConfiguredShape(
    resource: { kind: string; metadata?: { module?: unknown } },
    aliases: KindResolver | undefined,
    aliasesByModule: ReadonlyMap<string, KindResolver> | undefined,
    configured: NamedShapeLookup,
  ): boolean {
    return this.reach.kindReadsConfiguredShape(resource, aliases, aliasesByModule, configured);
  }

  declaredReachOf(
    resource: { kind: string; metadata?: { module?: unknown } },
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
    configured?: NamedShapeLookup,
  ): DeclaredReach | undefined {
    return this.reach.declaredReachOf(resource, aliases, aliasesByModule, configured);
  }

  resolveSchemaFromNode(
    schemaFrom: string,
    ownerScope: AliasResolver,
  ): Record<string, any> | undefined {
    return this.reach.resolveSchemaFromNode(schemaFrom, ownerScope);
  }

  ancestryResolved(kind: string): boolean {
    return this.ancestry.ancestryResolved(kind);
  }

  roleMissingEnd(kind: string): string | undefined {
    return this.ancestry.roleMissingEnd(kind);
  }

  subtypes(kind: string): ResourceDefinition[] {
    return this.ancestry.subtypes(kind);
  }

  assignableKinds(constraint: string): ResourceDefinition[] {
    return this.ancestry.assignableKinds(constraint);
  }

  isAssignable(candidate: string, constraint: string, isDeclaration = false): boolean {
    return this.ancestry.isAssignable(candidate, constraint, isDeclaration);
  }

  kinds(): string[] {
    return this.kindMap.kinds();
  }
}
