/**
 * The one reading of a `ports:` block — the CEL scope's brands, the need table's
 * port rules, the kernel's port resolution and the application contract all
 * take it. A leaf: it reads the document and the argument bindings alone, so
 * the CEL environment can type `ports` without reaching the requirement readers.
 *
 * Browser-safe.
 */

import { readApplicationArguments, type ArgBinding } from "./application-arguments.js";

export type ApplicationContractArg =
  | { form: "flag"; flag: string; short: string }
  | { form: "position"; position: number };

export type PortTransport = "tcp" | "udp";
export type PortExposure = "network" | "local";

/** A `ports:` entry as declared, before any requiredness is decided. */
export interface ApplicationPortDeclaration {
  name: string;
  /** `''` when the entry declares none. */
  description: string;
  /** The environment variable bound by `env:`; `''` when unbound. */
  env: string;
  /** The declared `default:` — present exactly when the entry declares one. */
  default?: unknown;
  arg: ApplicationContractArg | null;
  /** The application protocol (`http`, `dns`); `''` when the entry declares none. */
  protocol: string;
  transport: PortTransport;
  exposure: PortExposure;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The object entries of one block of a module document, in declaration order. */
export function moduleBlockEntries(moduleDoc: Record<string, unknown>, block: string): Array<[string, Record<string, unknown>]> {
  const entries = moduleDoc[block];
  if (!isRecord(entries)) return [];
  return Object.entries(entries).filter((entry): entry is [string, Record<string, unknown>] =>
    isRecord(entry[1]),
  );
}

/** The entry's `default:`, present exactly when it declares one. */
export function declaredDefault(entry: Record<string, unknown>): { default?: unknown } {
  return Object.hasOwn(entry, "default") ? { default: entry.default } : {};
}


export function contractArgOf(binding: ArgBinding | undefined): ApplicationContractArg | null {
  if (!binding) return null;
  return binding.form === "flag"
    ? { form: "flag", flag: binding.flag, short: binding.short ?? "" }
    : { form: "position", position: binding.position };
}


/** The `ports:` entries a module document declares, in declaration order — the
 *  one reading of the block every consumer takes, whatever the document's kind. */
export function readApplicationPorts(moduleDoc: unknown): ApplicationPortDeclaration[] {
  if (!isRecord(moduleDoc)) return [];
  const { bindings } = readApplicationArguments(moduleDoc);
  return moduleBlockEntries(moduleDoc, "ports").map(([name, entry]) => ({
    name,
    description: typeof entry.description === "string" ? entry.description : "",
    env: typeof entry.env === "string" ? entry.env : "",
    ...declaredDefault(entry),
    arg: contractArgOf(bindings.find((binding) => binding.block === "ports" && binding.name === name)),
    protocol: typeof entry.protocol === "string" ? entry.protocol : "",
    transport: entry.transport === "udp" ? "udp" : "tcp",
    exposure: entry.exposure === "local" ? "local" : "network",
  }));
}

/** The brand a port's resolved value carries: `Telo.TcpPort` / `Telo.UdpPort`
 *  by its transport. */
export function portBrand(port: Pick<ApplicationPortDeclaration, "transport">): string {
  return port.transport === "udp" ? "Telo.UdpPort" : "Telo.TcpPort";
}

/** The schema of a port's resolved value: its brand, carrying its protocol as
 *  the brand's `protocol` argument when it declares one. */
export function portValueSchema(
  port: Pick<ApplicationPortDeclaration, "transport" | "protocol">,
): Record<string, unknown> {
  return {
    "x-telo-type": port.protocol ? { name: portBrand(port), protocol: port.protocol } : portBrand(port),
  };
}
