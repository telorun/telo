import type { Id, Project, Stage } from "@telorun/deploy-protocol";
import type { ControlPlane } from "./control-plane-client.js";
import type { DeploySession } from "./deploy-session.js";

/** The stage limit of a member or an invitation: ids on the wire, slugs on the command line. */

/** The project's stages where a limit has one to name, else none is asked for. */
export async function stagesNamedBy(session: DeploySession, controlPlane: ControlPlane, project: Project, limits: readonly (readonly Id[] | null)[]): Promise<readonly Stage[]> {
  return limits.some((limit) => limit !== null && limit.length > 0) ? session.stages(controlPlane, project) : [];
}

/** A limit as a line says it: `all stages`, the stages' slugs, or `no stage` for a limit to none. */
export function stageLimitText(limit: readonly Id[] | null, stages: readonly Stage[]): string {
  if (limit === null) return "all stages";
  if (limit.length === 0) return "no stage";
  return limit.map((id) => stages.find((stage) => stage.id === id)?.slug ?? id).join(", ");
}
