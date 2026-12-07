import type { ApplicationContract } from "@telorun/editor-protocol";
import type { SessionPort } from "../../../run/types";
import { formatDefault } from "./declared-env";
import { legacySessionPort } from "./frozen-application-read";

export interface DeclaredPortEntry {
  /** Logical name as declared in `ports:` (e.g. `http`). */
  name: string;
  /** Host env var the port number is bound to (e.g. `PORT`). */
  envVar: string;
  /** The application protocol (`http`, `dns`); `''` when the port declares none. */
  protocol: string;
  /** Absent only on an entry read from an engine that predates the contract. */
  transport?: "tcp" | "udp";
  exposure?: "network" | "local";
  /** Declared default rendered as a hint and used when no value is supplied. */
  defaultText?: string;
}

/** The Variables tab's rows for the contract's ports. Each port binds a host
 *  env var — its number is edited as an env value, like a variable. A port
 *  bound to no env var has no row. */
export function declaredPortEntries(contract: ApplicationContract): DeclaredPortEntry[] {
  return contract.ports
    .filter((port) => port.env !== "")
    .map((port) => ({
      name: port.name,
      envVar: port.env,
      protocol: port.protocol,
      transport: port.transport,
      exposure: port.exposure,
      defaultText: "default" in port ? formatDefault(port.default) : undefined,
    }));
}

/** Resolve declared ports against the env files' values into the PortMapping
 *  list sent to the runner. A port's number is the env value, falling back to
 *  the declared default; entries resolving outside 1–65535 are dropped. */
export function resolveDeclaredPorts(
  entries: readonly DeclaredPortEntry[],
  env: Record<string, string>,
): SessionPort[] {
  const out: SessionPort[] = [];
  for (const entry of entries) {
    const raw = env[entry.envVar] ?? entry.defaultText;
    if (raw === undefined) continue;
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    out.push(
      entry.transport !== undefined && entry.exposure !== undefined
        ? { port, env: entry.envVar, protocol: entry.protocol, transport: entry.transport, exposure: entry.exposure }
        : legacySessionPort(port, entry.envVar, entry.protocol),
    );
  }
  return out;
}
