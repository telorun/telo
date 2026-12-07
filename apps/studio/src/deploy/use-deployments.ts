import type { App, Environment, Project, Stage } from "@telorun/deploy-protocol";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useDeployControlPlanes, type DeployControlPlane } from "./control-planes";
import { deployEnvironments, readDeployBlock, sameControlPlane } from "./deploy-block";
import { deployRefusalWords } from "./deploy-refusals";
import { findApp, listApps, listStages } from "./deploy-flow";
import { applicationPathIn, findMarker } from "./marker-file";
import { pathDirname } from "../loader/paths";
import type { WorkspaceAdapter } from "../model";

/** One environment of the application, with what names it. */
export interface EnvironmentView {
  key: string;
  controlPlane: DeployControlPlane;
  project: Project;
  stage: Stage;
  app: App;
  environment: Environment;
}

export type DeploymentsState =
  | { status: "loading" }
  | { status: "signed-out" }
  /** The marker sends the application nowhere yet. */
  | { status: "undeployed" }
  | { status: "failed"; message: string }
  | { status: "ready"; views: EnvironmentView[]; notes: string[] };

export interface DeploymentsContext {
  application: { name: string; manifestPath: string };
  rootDir: string;
  adapter: () => WorkspaceAdapter | null;
}

/**
 * What the application runs, per environment of its marker: the stages of each project the marker names
 * at a control plane Studio is signed in to, with the app's environment in each. An environment of a
 * control plane Studio is not signed in to is noted, never silently left out.
 */
export function useDeployments(context: DeploymentsContext | null) {
  const controlPlanes = useDeployControlPlanes();
  const [state, setState] = useState<DeploymentsState>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((n) => n + 1), []);

  const manifestPath = context?.application.manifestPath;
  const rootDir = context?.rootDir;
  const name = context?.application.name;
  const adapterOf = context?.adapter;

  useEffect(() => {
    if (!manifestPath || !rootDir || !name || !adapterOf) return;
    const control = new AbortController();
    void (async () => {
      try {
        const adapter = adapterOf();
        if (!adapter) throw new Error("The workspace is not open.");
        const marker = await findMarker(adapter, rootDir, pathDirname(manifestPath));
        const block = readDeployBlock(marker.text);
        if (block.problems.length > 0) throw new Error(`telo-workspace.yaml cannot be read for deploying:\n${block.problems.join("\n")}`);
        if (!block.settings) {
          setState(controlPlanes.length === 0 ? { status: "signed-out" } : { status: "undeployed" });
          return;
        }
        const appPath = applicationPathIn(marker, pathDirname(manifestPath));
        const targets = new Map<string, { entry: DeployControlPlane; project: string }>();
        const notes: string[] = [];
        for (const env of deployEnvironments(block.settings)) {
          if (env.project === null) continue;
          const entry = controlPlanes.find((candidate) => sameControlPlane(candidate.address, env.controlPlane));
          if (!entry) {
            const note = `Not signed in to ${env.controlPlane}, so ${env.stage ?? "the default stage"} is not shown.`;
            if (!notes.includes(note)) notes.push(note);
            continue;
          }
          targets.set(`${entry.address}\n${env.project}`, { entry, project: env.project });
        }
        const views: EnvironmentView[] = [];
        for (const { entry, project: projectId } of targets.values()) {
          const project = (await entry.client.call("getProject", { path: { project: projectId }, signal: control.signal })).body;
          const app = findApp(await listApps(entry.client, projectId, control.signal), { name, path: appPath });
          if (!app) continue;
          const stages = await listStages(entry.client, projectId, control.signal);
          entry.client.requireFor("listEnvironments");
          const environments = (await entry.client.call("listEnvironments", { path: { app: app.id }, query: { limit: 100 }, signal: control.signal })).body.items;
          for (const environment of environments) {
            const stage = stages.find((candidate) => candidate.id === environment.stageId);
            if (!stage) continue;
            views.push({ key: environment.id, controlPlane: entry, project, stage, app, environment });
          }
        }
        if (control.signal.aborted) return;
        if (views.length === 0 && notes.length > 0 && controlPlanes.length === 0) setState({ status: "signed-out" });
        else setState({ status: "ready", views, notes });
      } catch (error) {
        if (!control.signal.aborted) setState({ status: "failed", message: deployRefusalWords(error) });
      }
    })();
    return () => control.abort();
  }, [manifestPath, rootDir, name, adapterOf, controlPlanes, revision]);

  return useMemo(() => ({ state, reload }), [state, reload]);
}
