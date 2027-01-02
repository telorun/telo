import {
  InvokeError,
  resolveInvocableDispatcher,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type ResourceManifest,
} from "@telorun/sdk";

interface AddressBudgetResource extends ResourceManifest {
  budget?: unknown;
}

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

/**
 * One unit of the budget per client address: taken before a route runs its operation and given
 * back by the route. Without a budget nothing is bounded.
 */
class AddressBudget implements ResourceInstance {
  constructor(private readonly budget: Dispatch | undefined) {}

  async invoke(inputs: { op: "reserve" | "refund"; address: string }, invokeCtx?: InvokeContext) {
    if (this.budget === undefined) return {};
    const key = inputs.address;
    if (inputs.op === "refund") {
      await this.budget({ op: "settle", key, amount: 0, reserved: 1 }, invokeCtx);
      return {};
    }
    const { allowed, retryAfter } = (await this.budget({ op: "reserve", key, amount: 1 }, invokeCtx)) as {
      allowed: boolean;
      retryAfter: number;
    };
    if (!allowed) {
      throw new InvokeError("ERR_ACCOUNTS_UI_BUDGET_SPENT", "The address has spent its budget.", {
        retryAfter: Number(retryAfter),
      });
    }
    return {};
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: AddressBudgetResource, ctx: ResourceContext): Promise<AddressBudget> {
  return new AddressBudget(
    resource.budget === undefined
      ? undefined
      : resolveInvocableDispatcher(resource.budget, ctx, () => `AccountsUi.AccountApi "${resource.metadata.name}": 'budget'`),
  );
}

export function register(): void {}
