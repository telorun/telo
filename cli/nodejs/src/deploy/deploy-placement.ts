import { isId, type PlacementChoice, type Project } from "@telorun/deploy-protocol";
import type { ControlPlane } from "./control-plane-client.js";
import { ControlPlaneRefusal, notFound } from "./deploy-error.js";
import { allPages } from "./deploy-session.js";

/**
 * `--target`, where it says where a project or a stage is to run: one of the placements offered to the
 * caller — for a new project (`project` null) or in one — never looked up among the host's targets.
 */

export type TargetPlacement = Extract<PlacementChoice, { kind: "target" }>;

/** The targets offered to the caller, every page of them. */
async function offeredTargets(controlPlane: ControlPlane, project: Project | null, signal: AbortSignal | undefined): Promise<{ targetId: string; name: string }[]> {
  const offered = await allPages(async (cursor) => {
    const request = { query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) };
    return project === null ? (await controlPlane.call("listProjectPlacements", request)).body : (await controlPlane.call("listPlacements", { path: { project: project.id }, ...request })).body;
  });
  return offered.flatMap(({ placement }) => (placement.kind === "target" ? [{ targetId: placement.targetId, name: placement.name ?? placement.targetId }] : []));
}

/** The placement `target` names: an id as it is, a name looked up among the targets offered. */
export async function placementOf(controlPlane: ControlPlane, target: string, project: Project | null, signal: AbortSignal | undefined): Promise<TargetPlacement> {
  if (isId(target)) return { kind: "target", targetId: target };
  const offered = await offeredTargets(controlPlane, project, signal);
  const found = offered.find((candidate) => candidate.name === target);
  if (!found) throw notFound(controlPlane.address, `There is no target named '${target}' (${offered.map((candidate) => candidate.name).join(", ") || "there are none"}).`);
  return { kind: "target", targetId: found.targetId };
}

/** Sends a request that places a project or a stage; a `placement_required` of one naming no target names those offered. */
export async function namingOffered<Answer>(
  controlPlane: ControlPlane,
  project: Project | null,
  target: string | undefined,
  signal: AbortSignal | undefined,
  send: () => Promise<Answer>,
): Promise<Answer> {
  try {
    return await send();
  } catch (error) {
    if (target !== undefined || !(error instanceof ControlPlaneRefusal) || error.code !== "placement_required") throw error;
    throw error.offering((await offeredTargets(controlPlane, project, signal)).map((candidate) => candidate.name));
  }
}
