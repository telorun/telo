import type { ConformanceClient } from "./client.js";

/**
 * What a project's creation names as its placement: nothing where the host offers one or has a
 * default, the first offered where it offers several and no default.
 */
export async function projectPlacementChoice(client: ConformanceClient): Promise<{ placement?: Record<string, string> }> {
  const offered = await client.all("listProjectPlacements");
  const [first] = offered;
  if (!first || offered.length < 2 || offered.some(({ isDefault }: { isDefault: boolean }) => isDefault)) return {};
  const { kind, targetId, subscriptionId } = first.placement;
  return { placement: kind === "target" ? { kind, targetId } : { kind, subscriptionId } };
}
