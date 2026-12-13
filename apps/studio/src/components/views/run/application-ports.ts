import type { ParsedManifest } from "../../../model";
import { isAwaitingAnalysis } from "../../../language/settled-view-model";
import type { ViewModelStatus } from "../../../language/view-model-store";
import type { SessionPort } from "../../../run/types";
import { applicationInputsOf } from "./application-inputs";
import { resolveDeclaredPorts } from "./declared-ports";

/** Where the app set's ports are read from. */
export interface ApplicationPortsSource {
  /** The engine's view model of an Application; undefined while unasked. */
  statusOf(filePath: string): ViewModelStatus | undefined;
  /** The merged values of the Application's env files. */
  envOf(filePath: string): Promise<Record<string, string>>;
}

export type ApplicationPortsRead =
  /** An engine has not analysed an Application yet: no ports are read, so the
   *  set is never sent with ports that are not the Application's. */
  | { state: "waiting" }
  /** Each Application's ports, and what could not be read, in words. */
  | { state: "read"; ports: Map<string, SessionPort[]>; problems: string[] };

/**
 * The ports each Application declares, resolved against its env files, as the
 * session's app set carries them. Read only once every engine has answered: an
 * Application no engine can read carries none, its failure shown by the telo
 * status; one whose env files cannot be read takes the declared defaults, and
 * Run shows that failure as its blocker.
 */
export async function readApplicationPorts(
  applications: readonly ParsedManifest[],
  source: ApplicationPortsSource,
): Promise<ApplicationPortsRead> {
  const statuses = applications.map((manifest) => source.statusOf(manifest.filePath));
  if (statuses.some((status) => status === undefined || isAwaitingAnalysis(status))) return { state: "waiting" };
  const ports = new Map<string, SessionPort[]>();
  const problems: string[] = [];
  for (const [index, manifest] of applications.entries()) {
    const read = applicationInputsOf(statuses[index], manifest);
    if (read.state !== "read") {
      problems.push(
        `Couldn't read the ports of ${manifest.filePath}: ${read.state === "unavailable" ? read.reason : "no answer from the telo engine"}`,
      );
      ports.set(manifest.filePath, []);
      continue;
    }
    let env: Record<string, string> = {};
    try {
      env = await source.envOf(manifest.filePath);
    } catch (err) {
      problems.push(`Couldn't read the env files of ${manifest.filePath}: ${err instanceof Error ? err.message : String(err)}`);
    }
    ports.set(manifest.filePath, resolveDeclaredPorts(read.inputs.ports, env));
  }
  return { state: "read", ports, problems };
}
