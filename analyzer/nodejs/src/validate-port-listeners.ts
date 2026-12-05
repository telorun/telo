/**
 * `PORT_LISTENER_UNDECLARED` (warning): a root `ports:` entry no listen endpoint
 * reaches. A socket held for a port (supplied `0`, or held by the host or an
 * ancestor) is served only by a bind endpoint claiming it; any other server binds
 * the number itself and fails with `EADDRINUSE`. The kernel refuses each such entry
 * whose socket is held (`ERR_PORT_LISTENER_UNDECLARED`), computing the same set over
 * the configuration it runs with {@link undeclaredListenerPortsIn}.
 *
 * An entry is reached by a plain chain to `ports.<name>` at a bind endpoint's port
 * in the entry's own modules — a field typed as one, or a field a templated kind
 * forwards to one (`bind-endpoints.ts`), a scope member's included — at an import's
 * input that the import's `metadata.listenPortInputs` stamp says reaches a library's
 * endpoint, or in the `ports:` map a child application is fed through
 * `x-telo-application-source`.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AnalysisRegistry } from "./analysis-registry.js";
import { readApplicationSourceSlot, valueAtKeys } from "./application-source-slot.js";
import { readApplicationPorts, type ApplicationPortDeclaration } from "./application-ports.js";
import { bindReaderOf, portChainOf, type BindReader } from "./bind-endpoints.js";
import { isKindDocument } from "./kind-declaration.js";
import type { ListenPortInput } from "./listen-port-inputs.js";
import { isModuleKind } from "./module-kinds.js";
import { normalizeInlineResources } from "./normalize-inline-resources.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";

export const PORT_LISTENER_UNDECLARED = "PORT_LISTENER_UNDECLARED";

const SOURCE = "telo-analyzer";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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
  const app = manifests.find(
    (m) => m.kind === "Telo.Application" && rootModules.has(String(m.metadata?.name ?? "")),
  );
  if (!app) return undefined;
  const ports = readApplicationPorts(app);
  if (ports.length === 0) return undefined;
  const reached = new Set<string>();
  const reach = (value: unknown) => {
    const name = portChainOf(value);
    if (name !== undefined) reached.add(name);
  };
  const visit = (manifest: ResourceManifest, writtenIn: unknown): void => {
    if (manifest.kind === "Telo.Import") {
      const stamped = (manifest.metadata as { listenPortInputs?: unknown } | undefined)?.listenPortInputs;
      const supplied = (manifest as Record<string, unknown>).variables;
      if (!Array.isArray(stamped) || !isRecord(supplied)) return;
      for (const input of stamped as ListenPortInput[]) reach(supplied[input.input]);
      return;
    }
    if (isModuleKind(manifest.kind) || isKindDocument(manifest)) return;
    for (const endpoint of reader.endpointsOf(manifest, writtenIn)) reach(endpoint.port);
    const feeds = readApplicationSourceSlot(reader.schemaOf(manifest, writtenIn))?.feeds.ports;
    const fed = feeds ? valueAtKeys(manifest, feeds) : undefined;
    if (isRecord(fed)) Object.values(fed).forEach(reach);
  };
  for (const manifest of manifests) {
    const module = (manifest.metadata as { module?: unknown } | undefined)?.module;
    if (typeof module !== "string" || !rootModules.has(module) || analysisOnly(manifest)) continue;
    visit(manifest, manifest.metadata);
    // A scope member reaches like a top-level declaration, however the set holds it.
    if (manifest.kind !== "Telo.Import") {
      for (const member of reader.membersOf(manifest)) visit(member.declaration, member.writtenIn);
    }
  }
  return { app, ports: ports.filter((port) => !reached.has(port.name)) };
}

/** `PORT_LISTENER_UNDECLARED` at each root port of the entry's own modules no listen endpoint reaches. */
export function validatePortListeners(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  reader: BindReader,
  analysisOnly: (manifest: ResourceManifest) => boolean,
): AnalysisDiagnostic[] {
  const found = unreachedPorts(manifests, rootModules, reader, analysisOnly);
  if (!found) return [];
  const appName = String(found.app.metadata?.name ?? "");
  const filePath = (found.app.metadata as { source?: string } | undefined)?.source;
  return found.ports.map((port) => ({
    severity: DiagnosticSeverity.Warning,
    code: PORT_LISTENER_UNDECLARED,
    source: SOURCE,
    message:
      `Telo.Application/${appName}: ports.${port.name}${port.env ? ` (${port.env})` : ""} reaches no listen ` +
      `endpoint — no field typed as a bind endpoint reads it, directly, through a library input or as a child ` +
      `application's port. A socket held for it (the port supplied 0, or held by the host) has no server to ` +
      `claim it, so such a run is refused; feed ports.${port.name} to the server's listen endpoint, or supply a ` +
      `concrete port number.`,
    data: { resource: { kind: "Telo.Application", name: appName }, filePath, path: `ports.${port.name}` },
  }));
}

/**
 * The root ports no listen endpoint reaches in `manifests` — one configuration's
 * expanded set, as the kernel creates it — read through `registry`, its inline
 * declarations drawn out as the analysis reads them. The kernel refuses a held
 * socket for each, so the set is the running configuration's whichever analysis
 * the load made.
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
