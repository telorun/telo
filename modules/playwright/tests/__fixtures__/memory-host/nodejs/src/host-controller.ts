import {
  type OperationName,
  type OperationOutput,
  type PerformRequest,
  type PlaywrightHost,
  SessionEngine,
  type SessionOptions,
  type TabEntry,
} from "@telorun/playwright";
import { type Journal, isVersionedJournal } from "@telorun/record-stream";
import { type InvokeContext, type ResourceContext, type ResourceInstance, durationMs } from "@telorun/sdk";
import { MemoryBrowser, type MemoryPage, MemoryWeb } from "./memory-browser.js";

interface HostResource {
  kind: string;
  metadata: { name: string };
  journal?: unknown;
  encryptionKey?: Uint8Array;
  pages?: Record<string, MemoryPage>;
  allowedOrigins?: string[];
  timeout?: unknown;
  idleTimeout?: unknown;
  maxSessions?: number | bigint;
}

/** The session engine over a browser held in memory. */
export class MemoryHost implements PlaywrightHost, ResourceInstance {
  private engine: SessionEngine | undefined;
  private browser: MemoryBrowser | undefined;

  constructor(
    private readonly resource: HostResource,
    private readonly ctx: ResourceContext,
  ) {}

  init(ctx: ResourceContext) {
    return ctx.effect("browser sessions", async () => {
      const { resource } = this;
      const journal =
        resource.journal === undefined
          ? undefined
          : ctx.resolveRef(resource.journal, isVersionedJournal, () => `${resource.kind}: 'journal'`, "RecordStream.Journal");
      this.browser = new MemoryBrowser(new MemoryWeb(resource.pages ?? {}), ctx.clock, "memory", resource.allowedOrigins);
      const engine = new SessionEngine(this.ctx, {
        host: { kind: resource.kind, name: resource.metadata.name },
        driver: this.browser,
        journal: journal as Journal | undefined,
        encryptionKey: resource.encryptionKey,
        timeoutMs: durationMs(resource.timeout) ?? 30_000,
        idleTimeoutMs: durationMs(resource.idleTimeout),
        maxSessions: resource.maxSessions === undefined ? undefined : Number(resource.maxSessions),
        maxUploadBytes: 1_048_576,
      });
      this.engine = engine;
      return { result: undefined, inverse: () => engine.stop() };
    });
  }

  abi(): string {
    return this.held().abi();
  }

  open(request: { session: string; options: SessionOptions }, ctx: InvokeContext): Promise<{ tabs: TabEntry[] }> {
    return this.held().open(request, ctx);
  }

  close(request: { session: string }, ctx: InvokeContext): Promise<void> {
    return this.held().close(request, ctx);
  }

  perform<O extends OperationName>(request: PerformRequest<O>, ctx: InvokeContext): Promise<OperationOutput<O>> {
    return this.held().perform(request, ctx);
  }

  /** Browser contexts open now, for a test to see what was left behind. */
  openContexts(): number {
    return this.browser?.open ?? 0;
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private held(): SessionEngine {
    if (!this.engine) throw new Error("The memory browser host was used before it was initialized.");
    return this.engine;
  }
}

export function register(): void {}

export async function create(resource: HostResource, ctx: ResourceContext): Promise<MemoryHost> {
  return new MemoryHost(resource, ctx);
}
