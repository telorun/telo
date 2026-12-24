import {
  durationMs,
  RuntimeError,
  type EffectChain,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { fileURLToPath } from "node:url";
import { GUARD_SCRIPT } from "./process-tree-guard.js";
import type { StopSignal } from "./program-run.js";
import { ProgramSupervisor, type SupervisedProgram } from "./program-supervisor.js";
import type { RestartDelays } from "./restart-delay.js";

interface InstanceResource {
  metadata: { name: string };
  program: string;
  args?: string[];
  env?: Record<string, string | null>;
  cwd?: string;
  ports?: Record<string, number | bigint>;
  restart?: { initialDelay?: unknown; maxDelay?: unknown };
  stop?: { signal?: StopSignal; grace?: unknown };
}

const DEFAULT_INITIAL_DELAY_MS = 1_000;
const DEFAULT_MAX_DELAY_MS = 30_000;
const DEFAULT_GRACE_MS = 10_000;

/** A program run as a resource. It starts only where the application starts it, never when it is created. */
class Instance implements ResourceInstance {
  constructor(
    private readonly resource: InstanceResource,
    private readonly describe: string,
    private readonly restart: RestartDelays,
    private readonly graceMs: number,
    private readonly ctx: ResourceContext,
  ) {}

  run(runCtx?: InvokeContext): EffectChain<void> {
    return this.ctx
      .effect("kernel hold", async () => ({
        result: undefined,
        inverse: this.ctx.acquireHold(`program ${this.resource.metadata.name}`),
      }))
      .effect("supervised program", async () => {
        const supervisor = new ProgramSupervisor(await this.program(), this.describe, this.ctx);
        await supervisor.start(runCtx);
        return { result: undefined, inverse: () => supervisor.stop() };
      });
  }

  private async program(): Promise<SupervisedProgram> {
    const { program, args, env, cwd, ports, stop } = this.resource;
    return {
      program,
      args: args ?? [],
      env: environment(this.ctx.env, env ?? {}),
      cwd,
      ports: new Map(Object.entries(ports ?? {}).map(([name, port]) => [name, Number(port)])),
      restart: this.restart,
      stop: { signal: stop?.signal ?? "TERM", graceMs: this.graceMs },
      guardScript: fileURLToPath(await this.ctx.resolveControllerFile(GUARD_SCRIPT)),
    };
  }

  /** What the author configured, the values of `env` left out: only their names are published. */
  snapshot(): Record<string, unknown> {
    const { program, cwd, ports, env } = this.resource;
    return {
      program,
      ...(cwd === undefined ? {} : { cwd }),
      ports: { ...ports },
      envNames: Object.keys(env ?? {}),
    };
  }
}

/** The application's own environment with the resource's laid over it; a `null` removes a variable. */
function environment(
  inherited: Record<string, string | undefined>,
  overlay: Record<string, string | null>,
): Record<string, string> {
  const variables = new Map<string, string>();
  for (const [name, value] of Object.entries(inherited)) if (value !== undefined) variables.set(name, value);
  for (const [name, value] of Object.entries(overlay)) {
    if (value === null) variables.delete(name);
    else variables.set(name, value);
  }
  return Object.fromEntries(variables);
}

/** The creation-time twin of the PROCESS_RESTART_DELAY_INVALID rule. */
function restartDelays(describe: string, restart: InstanceResource["restart"]): RestartDelays {
  const initialMs = durationMs(restart?.initialDelay) ?? DEFAULT_INITIAL_DELAY_MS;
  const maxMs = durationMs(restart?.maxDelay) ?? DEFAULT_MAX_DELAY_MS;
  if (initialMs > maxMs) {
    throw new RuntimeError(
      "ERR_PROCESS_RESTART_DELAY_INVALID",
      `${describe}: 'restart.initialDelay' is longer than 'restart.maxDelay' (30s when omitted), so the delay could never grow to it.`,
    );
  }
  return { initialMs, maxMs };
}

export function register(): void {}

export async function create(resource: InstanceResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const describe = `Process.Instance "${resource.metadata.name}"`;
  return new Instance(
    resource,
    describe,
    restartDelays(describe, resource.restart),
    durationMs(resource.stop?.grace) ?? DEFAULT_GRACE_MS,
    ctx,
  );
}
