import { declaredContractShape, type ContractShapeHost } from "./declared-contract-shape.js";
import {
  effectiveAuthorSchema,
  slotKindResolverOf,
  valueSchemaFromProblems,
  type DefResolver,
  type KindSpelling,
} from "@telorun/analyzer";
import type {
  ControllerContext,
  ResourceContext,
  ResourceDefinition,
  ResourceInstance,
  RuntimeResource,
} from "@telorun/sdk";
import { RuntimeError, type ResourceManifest } from "@telorun/sdk";
import { refuseInvalidCallable, type DefinitionScopeHost } from "./callable-guard.js";
import { refuseRoleProblems } from "./role-guard.js";
import { refuseThrowsOutsideCeiling } from "./throws-ceiling-guard.js";
import { refuseInvalidRetryableMarks } from "./throws-retryable-guard.js";
import { registeredKindOf } from "./resource-definition-controller.js";
import { refuseInvalidObserves } from "./observes-guard.js";
import { refuseUnreportableObservedState } from "./observed-state-guard.js";
import { refuseInvalidCompletedWhen } from "./completed-when-guard.js";
import { refuseInvalidOutputTo } from "./output-to-guard.js";
import { refuseInvalidPasses, type PassesGuardHost } from "./passes-guard.js";
import { refuseInvalidRestInputs } from "./rest-inputs-guard.js";
import { refuseSlotRoleProblems } from "./slot-role-guard.js";
import { refuseInvalidZoneAnnotations } from "./zone-annotation-guard.js";
import { refuseInvalidCallsCoReferrers, type CoReferrerGuardHost } from "./calls-co-referrers-guard.js";
import { registeredIn } from "./registered-definitions.js";

type ResourceAbstractResource = RuntimeResource & {
  kind: "Telo.Abstract";
  metadata: {
    [key: string]: any;
    name: string;
    module?: string;
  };
  schema?: Record<string, any>;
  status?: Record<string, any>;
  extends?: string;
};

/**
 * Telo.Abstract meta-controller.
 *
 * An abstract declares a contract that other definitions may implement via `extends`.
 * It has no runtime instance
 * of its own and no controller to load — the `init()` just registers the definition
 * with the kernel's ControllerRegistry so `getDefinition(<abstractKind>)` returns it
 * during role resolution along `extends` and so `snapshot()` calls from the abstract's
 * extendedBy children can resolve its schema for runtime validation.
 */
class ResourceAbstract implements ResourceInstance {
  readonly kind: "ResourceAbstract" = "ResourceAbstract";

  constructor(readonly resource: ResourceAbstractResource) {}

  init(ctx: ResourceContext) {
    return ctx.effect(`${this.resource.kind} ${this.resource.metadata.name}`, async () => {
      await this.registerKind(ctx);
      return {
        result: undefined,
        inverse: () => registeredIn(ctx).forget(this),
      };
    });
  }

  private async registerKind(ctx: ResourceContext) {
    // Every hop resolves in the module that declared the definition it was read off.
    const resolveDef: DefResolver = (kind, from) =>
      (
        ctx as unknown as {
          resolveDefinitionIn(kind: string, module: string | undefined): ResourceDefinition | undefined;
        }
      ).resolveDefinitionIn(kind, (from ?? this.resource).metadata?.module);

    // Deferred until the ancestor is loaded, the rule the definition controller
    // follows: an abstract's role is its ancestor's, and the callable guard's
    // verdict turns on it. An `extends` that never resolves
    // therefore fails at boot — `validateExtends` is the static twin.
    if (this.resource.extends && !resolveDef(this.resource.extends)) {
      throw new RuntimeError(
        "ERR_LOCAL_REF_PENDING",
        `Telo.Abstract '${this.resource.metadata.name}': 'extends' target '${this.resource.extends}' is not loaded yet.`,
      );
    }
    refuseRoleProblems(this.resource as unknown as ResourceDefinition, resolveDef, ctx.moduleContext as unknown as KindSpelling);
    // A callable abstract is a signature with no implementation — refused for
    // the same declarations a callable definition is. See `callable-guard.ts`.
    refuseInvalidCallable(
      this.resource as unknown as ResourceDefinition,
      ctx as unknown as DefinitionScopeHost,
    );
    refuseThrowsOutsideCeiling(this.resource as unknown as ResourceDefinition, resolveDef);
    refuseInvalidRetryableMarks(this.resource as unknown as ResourceDefinition, resolveDef);

    // `telo check`'s twin is `VALUE_SCHEMA_FROM_INVALID`, through the same reader.
    const [valueSchemaProblem] = valueSchemaFromProblems(
      this.resource as unknown as Record<string, any>,
      effectiveAuthorSchema(this.resource as unknown as ResourceDefinition, resolveDef) as
        | Record<string, any>
        | undefined,
      declaredContractShape(
        ctx as unknown as ContractShapeHost,
        this.resource as unknown as Record<string, any>,
      ),
      slotKindResolverOf(
        (kind, from) => resolveDef(kind, from as ResourceDefinition | undefined) as Record<string, any> | undefined,
        (definition) =>
          effectiveAuthorSchema(definition as unknown as ResourceDefinition, resolveDef) as
            | Record<string, any>
            | undefined,
      ),
    );
    if (valueSchemaProblem) {
      throw new RuntimeError(
        "ERR_VALUE_SCHEMA_FROM_INVALID",
        `Telo.Abstract ${valueSchemaProblem.message}`,
      );
    }
    refuseInvalidObserves(
      this.resource as unknown as ResourceDefinition,
      this.resource.schema as Record<string, unknown> | undefined,
      effectiveAuthorSchema(this.resource as unknown as ResourceDefinition, resolveDef) as
        | Record<string, unknown>
        | undefined,
      resolveDef,
    );
    refuseUnreportableObservedState(this.resource as unknown as ResourceDefinition, resolveDef);
    refuseInvalidCompletedWhen(this.resource, this.resource.schema, ctx);
    refuseInvalidOutputTo(this.resource, this.resource.schema, ctx);
    refuseInvalidPasses(
      this.resource as unknown as ResourceDefinition,
      effectiveAuthorSchema(this.resource as unknown as ResourceDefinition, resolveDef),
      resolveDef,
      ctx as unknown as PassesGuardHost,
    );
    refuseInvalidRestInputs(this.resource, this.resource.schema);
    refuseSlotRoleProblems(this.resource as unknown as ResourceDefinition, this.resource.schema, resolveDef);
    refuseInvalidZoneAnnotations(
      this.resource as unknown as ResourceManifest,
      effectiveAuthorSchema(this.resource as unknown as ResourceDefinition, resolveDef) as
        | Record<string, unknown>
        | undefined,
    );
    // Recorded with the canonical kind `extends` names in THIS scope: an alias
    // belongs to the file that wrote it, and what the abstract means along the
    // chain is the analysis registry's answer folded through that kind.
    const canonicalExtends = this.resource.extends ? registeredKindOf(resolveDef(this.resource.extends)) : undefined;
    refuseInvalidCallsCoReferrers(
      this.resource as unknown as ResourceDefinition,
      canonicalExtends,
      ctx as unknown as CoReferrerGuardHost,
    );

    (ctx as unknown as { registerDefinition(definition: unknown, canonicalExtends?: string): void }).registerDefinition(
      this.resource,
      canonicalExtends,
    );
    registeredIn(ctx).record(this.resource, ctx.getControllerPolicy(), this);
  }
}

export function register(_ctx: ControllerContext): void {
  // Abstract is passive — no registration side-effects.
}

export async function create(resource: any, _ctx: ResourceContext): Promise<ResourceAbstract> {
  // Validated against the built-in `Telo.Abstract` entry where every resource is
  // created — the role roster first, then the schema.
  return new ResourceAbstract(resource as unknown as ResourceAbstractResource);
}

