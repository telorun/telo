import type { InvokeContext } from "@telorun/sdk";
import type { OperationName, OperationOutput, PerformRequest, PlaywrightHost, SessionOptions, TabEntry } from "../src/index.js";
import { FaultLink } from "./fault-link.js";

/** What a controller reaches a host through, as a network does a remote one. */
export class HostLink extends FaultLink<"open" | "close" | "perform"> implements PlaywrightHost {
  constructor(private readonly host: PlaywrightHost) {
    super();
  }

  abi(): string {
    return this.host.abi();
  }

  open(request: { session: string; options: SessionOptions }, ctx: InvokeContext): Promise<{ tabs: TabEntry[] }> {
    return this.pass("open", () => this.host.open(request, ctx));
  }

  close(request: { session: string }, ctx: InvokeContext): Promise<void> {
    return this.pass("close", () => this.host.close(request, ctx));
  }

  perform<O extends OperationName>(request: PerformRequest<O>, ctx: InvokeContext): Promise<OperationOutput<O>> {
    return this.pass("perform", () => this.host.perform(request, ctx));
  }
}
