import type { InvokeContext, ResourceContext } from "@telorun/sdk";
import type { Principal } from "./dashboard-actor.js";
import type { DashboardCatalog } from "./dashboard-catalog.js";
import { drawDashboard, type DrawnDashboard } from "./drawn-dashboard.js";
import type { ReadRequest } from "./open-dashboard.js";

export async function renderDashboard(
  catalog: DashboardCatalog,
  { dashboard, principal, locale, ...request }: ReadRequest & { dashboard: string; principal: Principal; locale?: string | null },
  invokeCtx: InvokeContext | undefined,
  ctx: ResourceContext,
): Promise<DrawnDashboard> {
  const open = await catalog.open({ dashboard, principal }, invokeCtx);
  try {
    return await drawDashboard(open, request, { lang: locale ?? undefined }, ctx, invokeCtx);
  } finally {
    await open.release();
  }
}
