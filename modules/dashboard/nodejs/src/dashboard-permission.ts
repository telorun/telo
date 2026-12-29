import { resolveInvocableDispatcher, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import type { CatalogKey } from "./catalog-keys.js";
import { actorOf, sameActor, type Principal } from "./dashboard-actor.js";
import { mayNot, mayNotUse } from "./dashboard-refusals.js";
import { askGuarded } from "./guarded-ask.js";
import type { Actor } from "./store-contract.js";

/** A dashboard as permission is judged by it. */
export interface JudgedDashboard {
  readonly name: string;
  readonly owner: Actor | null;
  readonly tags: readonly string[];
  readonly declared: boolean;
}

/**
 * Who may view, edit and use: the catalog's `policy`, or without one everyone, but only a
 * signed-in owner may edit. Every resource names by `type` the catalog's own key it stands under.
 */
export class DashboardPermission {
  constructor(
    private readonly policy: unknown,
    private readonly ctx: ResourceContext,
    private readonly describe: string,
  ) {}

  mayView(dashboard: JudgedDashboard, principal: Principal, invokeCtx?: InvokeContext): Promise<boolean> {
    return this.allows("dashboards.view", { type: "dashboards", ...dashboard }, principal, true, invokeCtx);
  }

  async permitView(dashboard: JudgedDashboard, principal: Principal, invokeCtx?: InvokeContext): Promise<void> {
    if (!(await this.mayView(dashboard, principal, invokeCtx))) throw mayNot(`view the dashboard ${dashboard.name}`);
  }

  mayEdit(dashboard: JudgedDashboard, principal: Principal, invokeCtx?: InvokeContext): Promise<boolean> {
    const owned = sameActor(dashboard.owner, actorOf(principal));
    return this.allows("dashboards.edit", { type: "dashboards", ...dashboard }, principal, owned, invokeCtx);
  }

  async permitEdit(dashboard: JudgedDashboard, principal: Principal, invokeCtx?: InvokeContext): Promise<void> {
    if (!(await this.mayEdit(dashboard, principal, invokeCtx))) throw mayNot(`edit the dashboard ${dashboard.name}`);
  }

  mayUse({ section, key }: CatalogKey, principal: Principal, invokeCtx?: InvokeContext): Promise<boolean> {
    return this.allows("dashboards.use", { type: section, key }, principal, true, invokeCtx);
  }

  /** Asks for the use of the entry the slot at a pointer into a document names. */
  async permitUse(entry: CatalogKey, pointer: string, principal: Principal, invokeCtx?: InvokeContext): Promise<void> {
    if (!(await this.mayUse(entry, principal, invokeCtx))) throw mayNotUse(entry.section, pointer);
  }

  private async allows(action: string, resource: Readonly<Record<string, unknown>>, principal: Principal, otherwise: boolean, invokeCtx?: InvokeContext): Promise<boolean> {
    if (this.policy == null) return otherwise;
    const ask = resolveInvocableDispatcher(this.policy, this.ctx, () => `${this.describe}: 'policy'`);
    const decision = (await askGuarded(
      () => ask({ principal, action, resource }, invokeCtx),
      { code: "ERR_DASHBOARD_POLICY_UNAVAILABLE", message: `${this.describe}: its policy failed when asked for \`${action}\`.` },
      this.ctx.log,
    )) as { allow?: unknown } | undefined;
    return decision?.allow === true;
  }
}
