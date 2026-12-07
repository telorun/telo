import type { Deployment, DeploymentEvent, Environment, PlacementChoice, Project, VersionChoice } from "@telorun/deploy-protocol";

import type { DeployClient } from "./deploy-client";
import {
  createDeployment,
  promoteFrom,
  realizePlan,
  uploadSource,
  type DeployDestination,
  type DeployPlan,
  type Located,
  type WorkspaceVersion,
} from "./deploy-flow";
import { followDeployment } from "./deploy-stream";

export type DeploySource =
  | { type: "workspace"; version: WorkspaceVersion }
  /** What another environment of the same control plane runs, as `--from` deploys it. */
  | { type: "environment"; project: Project; environment: Environment; stage: string | null };

export interface RunDeployOptions {
  client: DeployClient;
  plan: DeployPlan;
  destination: DeployDestination;
  source: DeploySource;
  telo: string | undefined;
  placement?: PlacementChoice;
  /** Writes the `deploy:` lines the first deploy leaves in the marker, once the project exists. */
  writeMarker?: (projectId: string) => Promise<void>;
  report: (line: string) => void;
  onEvent: (event: DeploymentEvent) => void;
  signal?: AbortSignal;
}

export interface DeployOutcome {
  located: Located;
  deployment: Deployment;
}

/** Whether a deployment ended with what it deployed serving. */
export function succeeded(deployment: Deployment): boolean {
  return deployment.status === "healthy";
}

/**
 * The deploy the CLI makes: create what is missing, upload the source the project does not hold, write
 * the marker's lines, create the deployment and follow it to its end.
 */
export async function runDeploy(options: RunDeployOptions): Promise<DeployOutcome> {
  const { client, source, signal } = options;
  if (source.type === "workspace") client.requireVersionType("source");
  const located = await realizePlan(client, options.plan, options.destination, options.placement, signal);
  for (const made of located.created) options.report(`created ${made}`);
  let created: Deployment;
  if (source.type === "workspace") {
    const { version } = source;
    options.report(`uploading ${version.bytes.length} bytes`);
    const sent = await uploadSource(client, located.project.id, version.digest, version.bytes, signal);
    if (!sent) options.report(`${client.address} holds the source already`);
    if (options.writeMarker) await options.writeMarker(located.project.id);
    const choice: VersionChoice = { type: "source", digest: version.digest };
    created = await createDeployment(client, located, choice, options.telo, version, signal);
  } else {
    if (options.writeMarker) await options.writeMarker(located.project.id);
    created = await promoteFrom(client, source, located, options.telo, source.stage, signal);
  }
  options.report(`${created.id}  ${created.status}`);
  const deployment = await followDeployment(client, created, options.onEvent, signal);
  return { located, deployment };
}
