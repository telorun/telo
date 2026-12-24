import { type InvokeContext, InvokeError, type ResourceInstance } from "@telorun/sdk";

/** A host contract generation this fixture answers. */
const ABI = "playwright_host-1";

interface FlakyHostResource {
  /** The codes the host's calls fail with, one per call in order; later calls answer. */
  failures?: string[];
}

/** A host whose first calls fail with declared codes; an answer's `title` counts the calls made. */
class FlakyHost implements ResourceInstance {
  private calls = 0;

  constructor(private readonly resource: FlakyHostResource) {}

  abi(): string {
    return ABI;
  }

  async open(): Promise<{ tabs: [] }> {
    return { tabs: [] };
  }

  async close(): Promise<void> {}

  async perform(_request: unknown, ctx: InvokeContext): Promise<{ tab: string; url: string; title: string }> {
    ctx.cancellation.throwIfCancelled();
    const code = this.resource.failures?.[this.calls++];
    if (code !== undefined) throw new InvokeError(code, `${code} (declared by the fixture).`, { session: "pws_fixture" });
    return { tab: "t1", url: "about:blank", title: String(this.calls) };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: FlakyHostResource): Promise<FlakyHost> {
  return new FlakyHost(resource);
}
