/**
 * `PORT_LISTENER_UNDECLARED` (warning): a root `ports:` entry a `Telo.DesktopHost`
 * need names that no listen endpoint reaches. The desktop host holds the socket for
 * that port, and a held socket is served only by a bind endpoint claiming it; any
 * other server binds the number itself and fails with `EADDRINUSE`. The kernel
 * refuses the run once the socket is held (`ERR_PORT_LISTENER_UNDECLARED`). Any
 * other port no endpoint reaches holds nothing the kernel cannot give up — supplied
 * `0` it is a free number the reader binds — so it is no finding.
 *
 * An entry is reached by a plain chain to `ports.<name>` at a bind endpoint's port
 * in the entry's own modules — a field typed as one, or a field a templated kind
 * forwards to one (`bind-endpoints.ts`), a scope member's included — at an import's
 * input that the import's `metadata.listenPortInputs` stamp says reaches a library's
 * endpoint, or in the `ports:` map a child application is fed through
 * `x-telo-application-source`. {@link undeclaredListenerPortsIn} answers every
 * unreached entry, which the kernel reads to know which `0` it holds as a socket.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AnalysisRegistry } from "./analysis-registry.js";
import { readApplicationPorts, type ApplicationPortDeclaration } from "./application-ports.js";
import { AS_WRITTEN, bindReaderOf, portChainOf, type BindReader } from "./bind-endpoints.js";
import { bindReachOf, plainBindSources } from "./bind-reach.js";
import { normalizeInlineResources } from "./normalize-inline-resources.js";
import { DESKTOP_HOST_TYPE } from "./desktop-host.js";
import { readNeeds } from "./need-type.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { entryApplication } from "./validate-port-binds.js";

export const PORT_LISTENER_UNDECLARED = "PORT_LISTENER_UNDECLARED";

const SOURCE = "telo-analyzer";

/**
 * The root Application of the entry's own modules and its `ports:` entries no
 * listen endpoint reaches. `analysisOnly` names the declarations one analysis adds
 * and a run of the same manifest does not (a template body's forward views): they
 * reach nothing, so the set never depends on how the analysis ran.
 */
function unreachedPorts(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  reader: BindReader,
  analysisOnly: (manifest: ResourceManifest) => boolean,
): { app: ResourceManifest; ports: ApplicationPortDeclaration[] } | undefined {
  const app = entryApplication(manifests, rootModules);
  if (!app) return undefined;
  const ports = readApplicationPorts(app);
  if (ports.length === 0) return undefined;
  const reached = new Set<string>();
  // A scope member reaches like a top-level declaration, however the set holds it.
  for (const item of bindReachOf(reader, plainBindSources(manifests, rootModules, reader, analysisOnly, true), AS_WRITTEN)) {
    const name = portChainOf(item.port);
    if (name !== undefined) reached.add(name);
  }
  return { app, ports: ports.filter((port) => !reached.has(port.name)) };
}

/** The `ports:` keys the application's `Telo.DesktopHost` needs name, as written. */
export function desktopHostPortNames(app: ResourceManifest): Set<string> {
  const names = new Set<string>();
  for (const need of readNeeds(app)) {
    const port = (need.parameters as { port?: unknown } | undefined)?.port;
    if (need.kind === DESKTOP_HOST_TYPE && typeof port === "string") names.add(port);
  }
  return names;
}

/** The finding at root port `port` of `app` no listen endpoint reaches. */
export function listenerDiagnostic(app: ResourceManifest, port: ApplicationPortDeclaration): AnalysisDiagnostic {
  const appName = String(app.metadata?.name ?? "");
  const filePath = (app.metadata as { source?: string } | undefined)?.source;
  return {
    severity: DiagnosticSeverity.Warning,
    code: PORT_LISTENER_UNDECLARED,
    source: SOURCE,
    message:
      `Telo.Application/${appName}: ports.${port.name}${port.env ? ` (${port.env})` : ""} reaches no listen ` +
      `endpoint — no field typed as a bind endpoint reads it, directly, through a library input or as a child ` +
      `application's port. The desktop host holds a socket for it, which has no server to claim it, so the run ` +
      `is refused; feed ports.${port.name} to the server's listen endpoint.`,
    data: { resource: { kind: "Telo.Application", name: appName }, filePath, path: `ports.${port.name}` },
  };
}

/** `PORT_LISTENER_UNDECLARED` at each root port of the entry's own modules a desktop host names and no listen endpoint reaches. */
export function validatePortListeners(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  reader: BindReader,
  analysisOnly: (manifest: ResourceManifest) => boolean,
): AnalysisDiagnostic[] {
  const found = unreachedPorts(manifests, rootModules, reader, analysisOnly);
  if (!found) return [];
  const held = desktopHostPortNames(found.app);
  return found.ports.filter((port) => held.has(port.name)).map((port) => listenerDiagnostic(found.app, port));
}

/**
 * The root ports no listen endpoint reaches in `manifests` — one configuration's
 * expanded set, as the kernel creates it — read through `registry`, its inline
 * declarations drawn out as the analysis reads them. A `0` supplied to one is a
 * free number the kernel does not hold; the set is the running configuration's
 * whichever analysis the load made.
 */
export function undeclaredListenerPortsIn(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  registry: AnalysisRegistry,
): Set<string> {
  const ctx = registry._context();
  const normalized = normalizeInlineResources([...manifests], ctx.definitions!, ctx.aliases, ctx.aliasesByModule);
  const found = unreachedPorts(normalized, rootModules, bindReaderOf(registry, rootModules), () => false);
  return new Set(found?.ports.map((port) => port.name) ?? []);
}
