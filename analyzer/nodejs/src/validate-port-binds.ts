/**
 * The bind checks: a bind endpoint whose port is a root `ports:` entry, held to
 * that entry's `exposure` by the address written beside it.
 *
 * - `PORT_LOOPBACK_BIND` — a `network` port bound to a loopback address: a runner
 *   exposing the port reaches nothing.
 * - `PORT_LOCAL_BIND_EXPOSED` — a `local` port bound to an address that is not
 *   loopback (written, wildcard, or the member's non-loopback default): the port
 *   would accept other machines.
 *
 * What is judged is the address as WRITTEN — a literal, the member left unset, or a
 * plain chain to a variable's `default:` — never a value from the environment: an
 * operator choosing an interface on their own machine is legitimate. An endpoint in
 * the entry's own modules — a field typed as one, or a field a templated kind
 * forwards to one — is reported at its address; one in a library whose port input
 * an import feeds from `ports.*` at that import (`metadata.listenPortInputs`). A
 * template body's forward views are not read: the forward is judged at the field
 * the consumer wrote.
 * The kernel refuses the same findings at load under `ERR_PORT_*`.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { readApplicationPorts, type ApplicationPortDeclaration } from "./application-ports.js";
import { isKindDocument } from "./kind-declaration.js";
import { portChainOf, type BindReader, type WrittenAddress } from "./bind-endpoints.js";
import { suppliedAddress, variableDefaultOf, type ListenPortInput } from "./listen-port-inputs.js";
import { isModuleKind } from "./module-kinds.js";
import { importAnchoredDiagnostic } from "./reaching-import.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf } from "./kind-spelling.js";

export const PORT_LOOPBACK_BIND = "PORT_LOOPBACK_BIND";
export const PORT_LOCAL_BIND_EXPOSED = "PORT_LOCAL_BIND_EXPOSED";

const SOURCE = "telo-analyzer";

/** The 16-bit groups of an IPv6 address, or undefined when `text` is not one. */
function ipv6Groups(text: string): number[] | undefined {
  let head = text;
  let tail: number[] = [];
  const v4 = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (v4) {
    const octets = ipv4Octets(v4[2]!);
    if (!octets) return undefined;
    head = v4[1]!.endsWith("::") ? v4[1]! : v4[1]!.slice(0, -1);
    tail = [(octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!];
  }
  const halves = head.split("::");
  if (halves.length > 2) return undefined;
  const read = (part: string): number[] | undefined => {
    if (part === "") return [];
    const groups = part.split(":");
    if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return undefined;
    return groups.map((group) => parseInt(group, 16));
  };
  const left = read(halves[0]!);
  const right = halves.length === 2 ? read(halves[1]!) : [];
  if (!left || !right) return undefined;
  const written = left.length + right.length + tail.length;
  if (halves.length === 1 ? written !== 8 : written > 7) return undefined;
  return [...left, ...Array<number>(8 - written).fill(0), ...right, ...tail];
}

function ipv4Octets(text: string): number[] | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!match) return undefined;
  const octets = match.slice(1).map(Number);
  return octets.every((octet) => octet <= 255) ? octets : undefined;
}

/** Whether an interface address is loopback: `localhost`, `127.0.0.0/8`, `::1` or an
 *  IPv4-mapped loopback (`::ffff:127.0.0.1`), in any case and with or without brackets. */
export function isLoopbackAddress(address: string): boolean {
  const host = address.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (host === "localhost") return true;
  const v4 = ipv4Octets(host);
  if (v4) return v4[0] === 127;
  const groups = ipv6Groups(host);
  if (!groups) return false;
  if (groups.slice(0, 7).every((group) => group === 0)) return groups[7] === 1;
  return groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff && groups[6]! >> 8 === 127;
}

/** The code `address` breaks for `port`, or undefined. */
function judged(port: ApplicationPortDeclaration, address: string): string | undefined {
  const loopback = isLoopbackAddress(address);
  if (port.exposure === "network" && loopback) return PORT_LOOPBACK_BIND;
  if (port.exposure === "local" && !loopback) return PORT_LOCAL_BIND_EXPOSED;
  return undefined;
}

/** The literal an address reads as, its importer's variables read for their defaults. */
function addressText(address: WrittenAddress, variables: unknown): { text: string; unset: boolean } | undefined {
  if ("literal" in address) return { text: address.literal, unset: address.unset === true };
  if ("input" in address) {
    const fallback = variableDefaultOf(variables, address.input);
    return fallback === undefined ? undefined : { text: fallback, unset: false };
  }
  return undefined;
}

function describeAddress(address: { text: string; unset: boolean }, read: WrittenAddress): string {
  if (address.unset) return `'${address.text}' (its default, the address left unset)`;
  if ("input" in read) return `'${address.text}' (the default of variable '${read.input}')`;
  return `'${address.text}'`;
}

function finding(code: string, port: ApplicationPortDeclaration, endpoint: string, address: string): string {
  return code === PORT_LOOPBACK_BIND
    ? `${endpoint} binds ${address}, a loopback address, but its port is ports.${port.name}, a network port: ` +
        `a runner exposing the port reaches nothing. Bind '0.0.0.0', or declare 'exposure: local' on ports.${port.name} ` +
        `when only this machine may connect.`
    : `${endpoint} binds ${address}, which is not loopback, but its port is ports.${port.name}, which declares ` +
        `'exposure: local': other machines could connect. Bind '127.0.0.1'.`;
}

/** The bind findings of the entry's own modules and of the libraries its imports feed. */
export function validatePortBinds(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  reader: BindReader,
  analysisOnly: (manifest: ResourceManifest) => boolean,
): AnalysisDiagnostic[] {
  const app = manifests.find(
    (m) => m.kind === "Telo.Application" && rootModules.has(String(m.metadata?.name ?? "")),
  );
  if (!app) return [];
  const ports = new Map(readApplicationPorts(app).map((port) => [port.name, port]));
  if (ports.size === 0) return [];
  const out: AnalysisDiagnostic[] = [];
  for (const manifest of manifests) {
    const module = (manifest.metadata as { module?: unknown } | undefined)?.module;
    if (typeof module !== "string" || !rootModules.has(module) || analysisOnly(manifest)) continue;
    if (manifest.kind === "Telo.Import") {
      out.push(...importFindings(manifest, ports, app));
      continue;
    }
    if (isModuleKind(manifest.kind) || isKindDocument(manifest)) continue;
    const name = String(manifest.metadata?.name ?? "");
    const filePath = (manifest.metadata as { source?: string } | undefined)?.source;
    for (const endpoint of reader.endpointsOf(manifest)) {
      const portName = portChainOf(endpoint.port);
      const port = portName === undefined ? undefined : ports.get(portName);
      if (!port) continue;
      const address = addressText(endpoint.address, app);
      const code = address && judged(port, address.text);
      if (!address || !code) continue;
      out.push({
        severity: DiagnosticSeverity.Error,
        code,
        source: SOURCE,
        message: `${printedKindOf(manifest)}/${name}: ${finding(code, port, endpoint.label, describeAddress(address, endpoint.address))}`,
        // An unset address has no node of its own: the field holding the endpoint stands for it.
        data: { resource: { kind: manifest.kind, name }, filePath, path: endpoint.anchor },
      });
    }
  }
  return out;
}

/** The findings of a library endpoint whose port input `importDoc` feeds from `ports.*`. */
function importFindings(
  importDoc: ResourceManifest,
  ports: ReadonlyMap<string, ApplicationPortDeclaration>,
  app: ResourceManifest,
): AnalysisDiagnostic[] {
  const metadata = (importDoc.metadata ?? {}) as Record<string, unknown>;
  const stamped = metadata.listenPortInputs;
  if (!Array.isArray(stamped)) return [];
  const supplied = ((importDoc as Record<string, unknown>).variables ?? {}) as Record<string, unknown>;
  const alias = String(metadata.name ?? "");
  const library = String(metadata.resolvedModuleName ?? alias);
  const out: AnalysisDiagnostic[] = [];
  for (const reached of stamped as ListenPortInput[]) {
    const portName = portChainOf(supplied[reached.input]);
    const port = portName === undefined ? undefined : ports.get(portName);
    if (!port) continue;
    const read =
      "input" in reached.address ? suppliedAddress(supplied[reached.address.input], reached.address.default) : reached.address;
    const address = addressText(read, app);
    const code = address && judged(port, address.text);
    if (!address || !code) continue;
    const endpoint =
      `${reached.endpoint.resource} in library '${reached.endpoint.module}' ('${reached.endpoint.address}', ` +
      `its port fed through variable '${reached.input}')`;
    out.push(
      importAnchoredDiagnostic(
        code,
        library,
        {
          alias,
          ...(typeof metadata.source === "string" ? { filePath: metadata.source } : {}),
          path: `variables.${reached.input}`,
          resource: { kind: "Telo.Import", name: alias },
        },
        finding(code, port, endpoint, describeAddress(address, read)),
        null,
      ),
    );
  }
  return out;
}
