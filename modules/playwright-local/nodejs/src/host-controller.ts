import {
  browserUnavailable,
  type OperationName,
  type OperationOutput,
  type PerformRequest,
  type PlaywrightHost,
  SessionEngine,
  type SessionOptions,
  type TabEntry,
} from "@telorun/playwright";
import { isVersionedJournal } from "@telorun/record-stream";
import { durationMs, integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { EgressGate } from "./egress-gate.js";
import { type BrowserSource, LocalDriver } from "./local-driver.js";
import { OriginRules } from "./origin-rules.js";
import type { EngineName } from "./playwright-library.js";

/** `Host` with what the module's needs answered. */
interface HostResource {
  /** The kind the host was declared as. */
  declaredAs: string;
  metadata: { name: string };
  engine: EngineName;
  executable?: string | { path: string };
  browsersDirectory?: string | null;
  journal?: unknown;
  encryptionKey?: string | null;
  idleTimeout?: unknown;
  absoluteLifetime?: unknown;
  maxSessions?: unknown;
  maxQueued?: unknown;
  maxSteps?: unknown;
  maxUploadBytes?: unknown;
  timeout?: unknown;
  allowedOrigins?: string[];
  blockedOrigins?: string[];
  egress?: string[];
}

/** Browser sessions in browsers this process runs. */
class LocalHost implements PlaywrightHost, ResourceInstance {
  private engine: SessionEngine | undefined;

  constructor(
    private readonly resource: HostResource,
    private readonly source: BrowserSource,
  ) {}

  init(ctx: ResourceContext) {
    const { resource } = this;
    return ctx
      .effect("browser process", async () => {
        const rules = new OriginRules(resource.allowedOrigins, resource.blockedOrigins);
        const driver = new LocalDriver(ctx, resource.engine, this.source, rules, new EgressGate(resource.egress, ctx.log));
        return { result: driver, inverse: () => driver.stop() };
      })
      .effect("browser sessions", async (driver) => {
        const engine = new SessionEngine(ctx, {
          host: { kind: resource.declaredAs, name: resource.metadata.name },
          driver,
          journal:
            resource.journal === undefined
              ? undefined
              : ctx.resolveRef(resource.journal, isVersionedJournal, () => `${resource.declaredAs}: 'journal'`, "RecordStream.Journal"),
          encryptionKey: resource.encryptionKey ? new Uint8Array(Buffer.from(resource.encryptionKey, "base64url")) : undefined,
          idleTimeoutMs: durationMs(resource.idleTimeout),
          absoluteLifetimeMs: durationMs(resource.absoluteLifetime),
          maxSessions: integerInput(resource.maxSessions),
          maxQueued: integerInput(resource.maxQueued),
          maxSteps: integerInput(resource.maxSteps),
          maxUploadBytes: integerInput(resource.maxUploadBytes),
          timeoutMs: durationMs(resource.timeout),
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

  snapshot(): Record<string, unknown> {
    return {};
  }

  private held(): SessionEngine {
    if (!this.engine) throw new Error("The browser host was used before it was initialized.");
    return this.engine;
  }
}

export function register(): void {}

export async function create(resource: HostResource): Promise<LocalHost> {
  return new LocalHost(resource, sourceOf(resource));
}

function sourceOf({ declaredAs, metadata, executable, browsersDirectory }: HostResource): BrowserSource {
  if (typeof executable === "string") return { channel: executable };
  if (executable) return { path: executable.path };
  if (browsersDirectory) return { directory: browsersDirectory };
  throw browserUnavailable(
    `${declaredAs} "${metadata.name}" has no browser to start: set \`executable\` to an installed one, or set TELO_HOST_STATE_DIR so that one can be downloaded into it.`,
  );
}
