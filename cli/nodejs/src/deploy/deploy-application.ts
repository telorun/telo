import {
  flattenForAnalyzer,
  readApplicationContract,
  splitIntegrity,
  type LoadedGraph,
  type Loader,
} from "@telorun/analyzer";
import { checkOne } from "../commands/check.js";
import { openSession, cacheTargetFor, type CheckSession } from "../check-session.js";
import { loadNeedTable } from "../load-need-table.js";
import { displaySourcePath, type Logger } from "../logger.js";
import type { ManifestInput } from "../manifest-input.js";
import { buildNeedsReport, type NeedsReport } from "../needs-report.js";
import { reportApplications } from "../needs-report-applications.js";
import {
  ApplicationLoadError,
  applicationReference,
  loadChildApplications,
  localModuleSources,
  type ApplicationClosure,
} from "../package/application-closure.js";
import { describeCandidates, unportableKinds } from "../package/portability.js";
import type { DeployApplication, DeployFindings, DeployInputs } from "./deploy-contract.js";

/** An application checked for deploying, as far as it could be read. */
export interface CheckedApplication {
  readonly session: CheckSession;
  /** Absent when a graph of the closure does not load, which the findings say. */
  readonly closure?: ApplicationClosure;
  readonly application: DeployApplication | null;
  readonly inputs: DeployInputs | null;
  readonly needs: NeedsReport | null;
}

/**
 * What every deploy of an application holds it to, whoever asks: the full `telo check` of the
 * application and of each application it runs, only controllers that are files, and every remote
 * import pinned. `input.cacheRoot` is the one cache read for all of them.
 */
export async function checkApplication(
  input: ManifestInput,
  findings: DeployFindings,
  log: Logger,
  options: { cacheWrite: boolean },
): Promise<CheckedApplication> {
  const target = cacheTargetFor(input);
  const session = openSession(target ? [target] : []);
  const reported = new Set<string>();
  const check = async (checked: ManifestInput): Promise<void> => {
    findings.diagnostics.push(...(await checkOne(checked, session, options.cacheWrite, log, reported)).diagnostics);
  };
  const unread: CheckedApplication = { session, application: null, inputs: null, needs: null };

  await check(input);
  const shown = displaySourcePath(input.entryPath);
  const closure = await loadClosure(session.loader, input.entryPath, shown, findings);
  if (!closure) return unread;
  const root = applicationDocument(closure.entry);
  if (!root) {
    findings.error(shown, "is not a Telo.Application. A library is imported, never deployed — deploy the application that imports it.");
    return unread;
  }
  for (const child of closure.children) {
    await check({ ...input, entryPath: applicationReference(child) });
  }

  for (const refusal of unportableKinds([
    ...flattenForAnalyzer(closure.entry),
    ...closure.children.flatMap((child) => flattenForAnalyzer(child)),
  ])) {
    const kind = refusal.module ? `${refusal.module}.${refusal.kind}` : refusal.kind;
    findings.refuse({
      code: "ERR_DEPLOY_CONTROLLER_NOT_PORTABLE",
      message: `${kind} has no controller that is a file on the machine running the application:\n${describeCandidates(refusal).join("\n")}`,
      details: { kind: refusal.kind, module: refusal.module ?? null, candidates: refusal.candidates },
    });
  }
  refuseUnpinnedImports(closure, findings);

  const read = { session, closure, application: applicationOf(root) };
  if (!findings.ok) return { ...read, inputs: null, needs: null };

  const loaded = await loadNeedTable(input.entryPath, log, "needs report");
  const applications = loaded ? await reportApplications(loaded, log) : undefined;
  if (!loaded || !applications) {
    // What `telo needs report` refuses, which the check above found nothing of.
    findings.error(shown, "has no needs report; `telo needs report` prints why.");
    return { ...read, inputs: null, needs: null };
  }
  const needs: NeedsReport = {
    ...buildNeedsReport(loaded.graph, loaded.table, loaded.needType, loaded.requirements, loaded.dimensions),
    applications,
  };
  const { variables, secrets, ports } = readApplicationContract(loaded.root, {
    inputs: loaded.requirements.inputs,
    dimensions: loaded.dimensions,
  })!;
  return { ...read, inputs: { variables, secrets, ports }, needs };
}

async function loadClosure(
  loader: Loader,
  entryPath: string,
  shown: string,
  findings: DeployFindings,
): Promise<ApplicationClosure | undefined> {
  try {
    const graph = await loader.loadGraph(entryPath, { desugarImports: true, migrate: true });
    return await loadChildApplications(loader, graph, shown);
  } catch (err) {
    // The check of the entry already said why its own graph does not load.
    const entryReported = findings.diagnostics.some((diagnostic) => diagnostic.severity === "error");
    if (!(err instanceof ApplicationLoadError) && entryReported) return undefined;
    if (!entryReported) findings.error(shown, err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

function applicationDocument(graph: LoadedGraph): Record<string, any> | undefined {
  return graph.entry.owner.manifests.find((manifest) => manifest?.kind === "Telo.Application") ?? undefined;
}

function applicationOf(root: Record<string, any>): DeployApplication {
  const metadata = (root.metadata ?? {}) as Record<string, unknown>;
  return {
    name: typeof metadata.name === "string" ? metadata.name : "app",
    ...(typeof metadata.version === "string" ? { version: metadata.version } : {}),
    ...(typeof metadata.description === "string" ? { description: metadata.description } : {}),
  };
}

/**
 * Every remote import a local module of the closure writes — in `imports:`, in a scope, or as the
 * application a resource runs — names its exact content, so one archive prepares to one closure.
 */
function refuseUnpinnedImports(closure: ApplicationClosure, findings: DeployFindings): void {
  const { graph } = closure;
  const refuse = (file: string, what: string, source: string, details: Record<string, unknown>): void => {
    const { base, integrity } = splitIntegrity(source);
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(base) || base.startsWith("file://") || integrity !== undefined) return;
    const manifest = displaySourcePath(file);
    findings.refuse({
      code: "ERR_DEPLOY_IMPORT_UNPINNED",
      message:
        `${manifest}: ${what} names '${source}' with no integrity pin. Run \`telo upgrade\` to write one, ` +
        `so what is deployed is decided by the source rather than by what the registry serves.`,
      details: { manifest, ...details, source },
    });
  };
  for (const { module } of localModuleSources(closure)) {
    for (const file of [module.owner, ...module.partials]) {
      for (const [alias, edge] of graph.importEdges.get(file.source) ?? []) {
        refuse(file.source, `import '${alias}'`, edge.targetRef, { alias });
      }
      for (const edge of graph.scopedImportEdges?.get(file.source) ?? []) {
        refuse(file.source, `import '${edge.alias}' of '${edge.holders[0]?.name ?? edge.holderKind}'`, edge.targetRef, { alias: edge.alias });
      }
      const ran = new Set<string>();
      for (const current of [closure.entry, ...closure.children]) {
        for (const loads of [current.applicationSources, current.moduleApplicationSources]) {
          for (const source of loads?.get(file.source)?.keys() ?? []) ran.add(source);
        }
      }
      for (const source of ran) refuse(file.source, "a child application", source, { application: true });
    }
  }
}
