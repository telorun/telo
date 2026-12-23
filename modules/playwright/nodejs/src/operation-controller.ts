import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { resolvePlaywrightHost } from "./host-contract.js";
import { answeredTabs, answeredUrl } from "./host-session.js";
import type { MainResponse, OperationInputs, OperationName, TabEntry } from "./operation-contract.js";

export interface OperationResource {
  kind: string;
  metadata: { name: string };
  host: unknown;
}

type Inputs<O extends OperationName> = OperationInputs<O> & { session: string; replay?: boolean };

/** One operation of an open session, forwarded to the host that runs its browser. */
class BrowserOperation<O extends OperationName> implements ResourceInstance {
  constructor(
    private readonly operation: O,
    private readonly resource: OperationResource,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke({ session, replay, ...inputs }: Inputs<O>, invocation: InvokeContext): Promise<Record<string, unknown>> {
    const { kind, metadata, host } = this.resource;
    const output = await resolvePlaywrightHost(this.ctx, host, () => `${kind} "${metadata.name}": 'host'`).perform(
      {
        session,
        operation: this.operation,
        inputs: inputs as unknown as OperationInputs<O>,
        ...(replay === undefined ? {} : { replay }),
      },
      invocation,
    );
    const answer = output as Record<string, unknown>;
    if ("tabs" in answer) return { ...answer, tabs: answeredTabs(answer.tabs as TabEntry[]) };
    // A listed request has a `url` of its own, which is text.
    if (!("tab" in answer)) return answer;
    const response = answer.response as MainResponse | null | undefined;
    return {
      ...answer,
      url: answeredUrl(answer.url as string),
      ...(response ? { response: { ...response, url: answeredUrl(response.url) } } : {}),
    };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export interface OperationController {
  register(): void;
  create(resource: OperationResource, ctx: ResourceContext): Promise<ResourceInstance>;
}

/** The controller of the kind running `operation`. */
export function operationController(operation: OperationName): OperationController {
  return {
    register: () => {},
    create: async (resource, ctx) => new BrowserOperation(operation, resource, ctx),
  };
}
