/**
 * FROZEN: the read of an Application's inputs from its parsed file, kept only
 * for a module Studio edits against an engine that predates the view model's
 * `applicationContract` member. It knows no `transport`, `exposure` or
 * requirement verdict and never will. Delete this file, `legacySessionPort`'s
 * callers and the `frozen` branch of `applicationInputsOf` when Studio drops
 * those engines.
 */
import { sensitiveEnvironmentInputs } from "@telorun/analyzer";
import type { ParsedManifest } from "../../../model";
import type { SessionPort } from "../../../run/types";
import type { ApplicationInputs } from "./application-inputs";
import type { DeclaredEnvEntry } from "./DeclaredEnvEditor";
import { formatDefault, isSupportedType, summariseConstraints } from "./declared-env";
import type { DeclaredPortEntry } from "./declared-ports";

/** A port an engine before the contract declared: its protocol was the
 *  transport, read as `tcp` → `http`, network — the mapping it stands for. */
export function legacySessionPort(port: number, env: string, protocol: string): SessionPort {
  const transport = protocol === "udp" ? "udp" : "tcp";
  return { port, env, protocol: transport === "tcp" ? "http" : "udp", transport, exposure: "network" };
}

export function frozenApplicationInputs(manifest: ParsedManifest | null | undefined): ApplicationInputs {
  if (!manifest || manifest.kind !== "Application") return { env: [], ports: [], sensitive: [] };
  const env: DeclaredEnvEntry[] = [];
  collectEnv(manifest.variables, false, env);
  collectEnv(manifest.secrets, true, env);
  return {
    env,
    ports: collectPorts(manifest.ports),
    sensitive: sensitiveEnvironmentInputs({ kind: "Telo.Application", secrets: manifest.secrets }, []),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function collectEnv(block: unknown, secret: boolean, out: DeclaredEnvEntry[]): void {
  if (!isRecord(block)) return;
  for (const [name, raw] of Object.entries(block)) {
    if (!isRecord(raw)) continue;
    const envVar = typeof raw.env === "string" ? raw.env : null;
    const type = typeof raw.type === "string" ? raw.type : null;
    if (!envVar || !isSupportedType(type)) continue;
    const defaultText = formatDefault(raw.default);
    out.push({ name, envVar, type, secret, required: defaultText === undefined, defaultText, constraints: summariseConstraints(raw) });
  }
}

function collectPorts(block: unknown): DeclaredPortEntry[] {
  if (!isRecord(block)) return [];
  const out: DeclaredPortEntry[] = [];
  for (const [name, raw] of Object.entries(block)) {
    if (!isRecord(raw)) continue;
    const envVar = typeof raw.env === "string" ? raw.env : null;
    if (!envVar) continue;
    out.push({
      name,
      envVar,
      protocol: raw.protocol === "udp" ? "udp" : "tcp",
      defaultText: typeof raw.default === "string" || typeof raw.default === "number" ? String(raw.default) : undefined,
    });
  }
  return out;
}
