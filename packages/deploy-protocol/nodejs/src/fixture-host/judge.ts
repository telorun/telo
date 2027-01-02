import { DEFINITIONS } from "../generated/definitions.js";
import type { Id, Project, Stage } from "../generated/shapes.js";
import { effectiveRole, permits, type RequestDefinition, type RolePlace, type RoleProject, type RoleSource } from "../requests.js";
import type { SchemaNode } from "../schema-validator.js";
import { Refusal } from "./refusal.js";
import type { Caller } from "./host.js";

const HOST_ADMIN = "Only the host's admin, with a credential limited to nothing, may do this.";

/** An admin whose credential is limited to no project or stage. */
export function isHostAdmin({ role, projects, stages }: Caller): boolean {
  return role === "admin" && projects === null && stages === null;
}

/** What gives the caller a role in a project: the credential itself and its membership of it. */
export function roleSources(caller: Caller, membership: RoleSource | null): readonly RoleSource[] {
  const own = { role: caller.role, projects: caller.projects, stages: caller.stages };
  return membership ? [own, membership] : [own];
}

export interface Judged {
  readonly definition: RequestDefinition;
  readonly parameters: Readonly<Record<string, string>>;
  readonly caller: Caller;
  /** The project the request names and the stage it acts in; null where it names none that is there. */
  readonly scope: { readonly projectId: Id | null; readonly stageId: Id | null; readonly protected: boolean } | null;
  /** What gives the caller a role in that project, limits and all. */
  readonly sources: readonly RoleSource[];
  /** The ids of that project's stages. */
  readonly stageIds: readonly Id[];
  /** `Access.canCreateProjects`. */
  readonly mayCreateProjects: boolean;
}

/** Refuses a request the caller may not send: `not_found` for what it may not see, else `insufficient_role`. */
export function judge({ definition, parameters, caller, scope, sources, stageIds, mayCreateProjects }: Judged): void {
  const deny = (requiredRole: string | null, stageId: Id | null, detail?: string): never => {
    throw new Refusal("insufficient_role", detail, { extensions: { requiredRole, stageId } });
  };
  const projectId = scope?.projectId ?? null;
  const project: RoleProject | null = projectId === null ? null : { projectId, stageIds };
  if (project !== null && effectiveRole(sources, project) === null) throw new Refusal("not_found");
  switch (definition.scope) {
    case "none":
      return;
    case "host":
      if (definition.role === null) return;
      if (!isHostAdmin(caller)) deny(null, null, HOST_ADMIN);
      if (caller.hostRequestsRefused !== undefined) deny(null, null, caller.hostRequestsRefused);
      return;
    case "project-creation":
      if (!mayCreateProjects) {
        deny(
          null,
          null,
          caller.principal.type === "user"
            ? "This account may not create projects here. Ask for an invitation to one, or ask the host's admin to let you create them."
            : "This credential may not create projects. Only the host's admin, with a credential limited to nothing, may.",
        );
      }
      return;
    case "project-or-self":
      // A deploy token is nobody's account, so never "self".
      if (caller.principal.type === "user" && parameters.account === caller.principal.id && project !== null) return;
      break;
    case "project":
      break;
    default:
      // An id that does not exist reads as one in an unseen project.
      if (projectId === null && Object.keys(parameters).length > 0) throw new Refusal("not_found");
      deny(null, null, "This host does not know who may send this request.");
  }
  const role = definition.role;
  if (role === null) return;
  if (project === null) throw new Refusal("not_found");
  const stage = scope!.stageId === null ? null : { projectId: project.projectId, id: scope!.stageId, protected: definition.protectedStage && scope!.protected };
  const minimum = role as "viewer" | "deployer" | "admin";
  if (permits(effectiveRole(sources, stage ?? project), minimum)) return;
  /** Whether a source would do here but for its stage limit and the protection; one of another project never does. */
  const wouldDo = (source: RoleSource): boolean => permits(effectiveRole([{ ...source, stages: null }], project), minimum);
  // The protection alone stands against an unlimited source that would do elsewhere.
  const byProtection = stage?.protected === true && sources.some((source) => source.stages === null && wouldDo(source));
  deny(byProtection ? "admin" : minimum, stage !== null && sources.some(wouldDo) ? stage.id : null);
}

/**
 * `body`, an answer of the definition `shape`, with the caller's role written into every project in it
 * and, with `stageRoles`, into every stage.
 */
export function shownTo(shape: string, body: unknown, roleIn: (place: RolePlace) => string | null, stageIdsOf: (projectId: Id) => readonly Id[], stageRoles: boolean): unknown {
  const walk = (node: SchemaNode, value: any): any => {
    const schema = node as { $ref?: string; anyOf?: SchemaNode[]; allOf?: SchemaNode[]; items?: SchemaNode; properties?: Record<string, SchemaNode> };
    if (value === null || typeof value !== "object") return value;
    if (schema.$ref) return named(schema.$ref.slice("#/$defs/".length), value);
    const branch = schema.allOf?.[0] ?? schema.anyOf?.find((one) => "$ref" in one);
    if (branch) return walk(branch, value);
    if (schema.items) return (value as unknown[]).map((item) => walk(schema.items!, item));
    if (!schema.properties) return value;
    return Object.fromEntries(Object.entries(value as object).map(([name, member]) => [name, schema.properties![name] ? walk(schema.properties![name], member) : member]));
  };
  const named = (name: string, value: any): any => {
    const shown = walk(DEFINITIONS[name]!, value);
    const { id } = shown as Project;
    if (name === "Project") return { ...shown, role: roleIn({ projectId: id, stageIds: stageIdsOf(id) }) };
    if (name !== "Stage" || !stageRoles) return shown;
    const stage = shown as Stage;
    return { ...stage, role: roleIn(stage) };
  };
  return named(shape, body);
}
