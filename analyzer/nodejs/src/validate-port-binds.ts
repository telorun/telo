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
import { AS_WRITTEN, endpointLabel, portChainOf, type BindReader, type WrittenAddress } from "./bind-endpoints.js";
import { bindReachOf, plainBindSources } from "./bind-reach.js";
import { variableDefaultOf, type ListenPortInput } from "./listen-port-inputs.js";
import { importAnchoredDiagnostic } from "./reaching-import.js";
import { pathText } from "./template-expansion.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf, printedModuleName } from "./kind-spelling.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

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

export interface BindVerdict {
  readonly code: string;
  readonly port: ApplicationPortDeclaration;
  readonly address: string;
}

/** What an endpoint's port and written address break, and how the finding
 *  describes the address — undefined where its port is no root `ports:` entry,
 *  the address is not judged, or the two agree. `app` is the root Application,
 *  whose variables an address reading one is read through. */
export function bindVerdict(
  ports: ReadonlyMap<string, ApplicationPortDeclaration>,
  portValue: unknown,
  address: WrittenAddress,
  app: unknown,
): BindVerdict | undefined {
  const portName = portChainOf(portValue);
  const port = portName === undefined ? undefined : ports.get(portName);
  if (!port) return undefined;
  const text = addressText(address, app);
  const code = text && judged(port, text.text);
  if (!text || !code) return undefined;
  return { code, port, address: describeAddress(text, address) };
}

/** The finding at an endpoint of the entry's own modules. */
export function endpointBindDiagnostic(
  verdict: BindVerdict,
  resource: { readonly kind: string; readonly name: string },
  shown: string,
  label: string,
  filePath: string | undefined,
  path: string,
): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: verdict.code,
    source: SOURCE,
    message: `${shown}/${resource.name}: ${finding(verdict.code, verdict.port, label, verdict.address)}`,
    // An unset address has no node of its own: the field holding the endpoint stands for it.
    data: { resource, filePath, path },
  };
}

/** The finding of a library endpoint whose port input the import `metadata`
 *  stamps feeds from `ports.*`, at `via`. */
export function importBindDiagnostic(
  verdict: BindVerdict,
  metadata: Readonly<Record<string, unknown>>,
  reached: ListenPortInput,
  via: { readonly resource: { readonly kind: string; readonly name: string }; readonly filePath: string | undefined; readonly path: string },
): AnalysisDiagnostic {
  const alias = String(metadata.name ?? "");
  const library = String(metadata.resolvedModule ?? alias);
  const endpoint =
    `${reached.endpoint.resource} in library '${printedModuleName(reached.endpoint.module)}' ('${reached.endpoint.address}', ` +
    `its port fed through variable '${reached.input}')`;
  return importAnchoredDiagnostic(
    verdict.code,
    library,
    { alias, ...(via.filePath !== undefined ? { filePath: via.filePath } : {}), path: via.path, resource: via.resource },
    finding(verdict.code, verdict.port, endpoint, verdict.address),
    null,
  );
}

/** The root Application of the entry's own modules, among `manifests`. */
export function entryApplication(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
): ResourceManifest | undefined {
  return manifests.find((m) => m.kind === "Telo.Application" && rootModules.has(moduleIdentityOfDocument(m) ?? ""));
}

/** The bind findings of the entry's own modules and of the libraries its imports feed. */
export function validatePortBinds(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  reader: BindReader,
  analysisOnly: (manifest: ResourceManifest) => boolean,
): AnalysisDiagnostic[] {
  const app = entryApplication(manifests, rootModules);
  if (!app) return [];
  const ports = new Map(readApplicationPorts(app).map((port) => [port.name, port]));
  if (ports.size === 0) return [];
  const out: AnalysisDiagnostic[] = [];
  const sources = plainBindSources(manifests, rootModules, reader, analysisOnly, false);
  for (const item of bindReachOf(reader, sources, AS_WRITTEN)) {
    if (item.reach === "fed") continue;
    const verdict = bindVerdict(ports, item.port, item.reach === "endpoint" ? item.endpoint.address : item.address, app);
    if (!verdict) continue;
    const manifest = item.source;
    const metadata = (manifest.metadata ?? {}) as Record<string, unknown>;
    const filePath = typeof metadata.source === "string" ? metadata.source : undefined;
    if (item.reach === "input") {
      const alias = String(metadata.name ?? "");
      out.push(
        importBindDiagnostic(verdict, metadata, item.input, {
          resource: { kind: "Telo.Import", name: alias },
          filePath,
          path: `variables.${item.input.input}`,
        }),
      );
      continue;
    }
    out.push(
      endpointBindDiagnostic(
        verdict,
        { kind: manifest.kind, name: String(metadata.name ?? "") },
        printedKindOf(manifest),
        endpointLabel(item.endpoint.named, pathText),
        filePath,
        pathText(item.endpoint.anchor),
      ),
    );
  }
  return out;
}
