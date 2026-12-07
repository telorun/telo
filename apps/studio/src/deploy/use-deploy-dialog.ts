import { isTauri } from "@tauri-apps/api/core";
import type { DeploymentEvent, Environment, Project } from "@telorun/deploy-protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DirectoryNotFoundError } from "../loader/adapters/directory-not-found";
import { pathDirname, pathJoin } from "../loader/paths";
import type { Workspace, WorkspaceAdapter } from "../model";
import { useDeployControlPlanes, type DeployControlPlane } from "./control-planes";
import {
  chooseDeployTelo,
  deployEnvironments,
  deployMarkerEdit,
  readDeployBlock,
  sameControlPlane,
  writeDeployMarker,
  type DeployEnvironment,
} from "./deploy-block";
import { locateDiagnostics, locatedWords } from "./source-diagnostics";
import { isolationOf } from "./deploy-isolation";
import { deployRefusalWords } from "./deploy-refusals";
import {
  findApp,
  listApps,
  listStages,
  planDeploy,
  ProjectChoiceRequired,
  type DeployDestination,
  type DeployPlan,
} from "./deploy-flow";
import { runDeploy, succeeded, type DeployOutcome } from "./deploy-run";
import { applicationPathIn, findMarker, type MarkerFile } from "./marker-file";
import { packWorkspaceSource, type SourceReader, type WorkspaceSource } from "./workspace-source";
import { commitOf, dirtyWords, provenanceOf, readGitState, type WorkspaceCommit } from "./workspace-commit";

/** What the editor hands the dialog about the application being deployed. */
export interface DeployContext {
  application: { name: string; version?: string; manifestPath: string };
  workspace: Workspace;
  rootDir: string;
  /** How the open workspace is stored; only a desktop folder has a commit to record. */
  storage: "folder" | "browser" | "cloud";
  adapter: () => WorkspaceAdapter | null;
  /** The telo version the module is edited against, when it has one. */
  editedTelo: string | undefined;
}

export const OTHER = "other";

export interface EnvironmentChoice extends DeployEnvironment {
  key: string;
}

export type BuildState =
  | { status: "building" }
  | { status: "ready"; archive: WorkspaceSource; commit: WorkspaceCommit }
  | { status: "refused"; message: string };

export type PlanState = { status: "idle" } | { status: "reading" } | { status: "ready"; plan: DeployPlan; isolated: boolean | null } | { status: "failed"; message: string; projects?: readonly Project[] };

export type RunState =
  | { status: "idle" }
  | { status: "running"; lines: string[] }
  | { status: "done"; lines: string[]; outcome: DeployOutcome }
  | { status: "failed"; lines: string[]; message: string };

/** The other environments of the destination's control plane a deploy can copy from. */
export interface FromChoice {
  key: string;
  label: string;
  stage: string | null;
  project: string | null;
}

function adapterSource(adapter: WorkspaceAdapter): SourceReader {
  return { readBytes: (path) => adapter.readBytes(path), listDir: (path) => adapter.listDir(path) };
}

/** Whether `path` names a file, for the plan's check of the apps the project records. */
async function fileExists(adapter: WorkspaceAdapter, path: string): Promise<boolean> {
  try {
    return (await adapter.listDir(pathDirname(path))).some((entry) => entry.name === path.slice(path.lastIndexOf("/") + 1));
  } catch (error) {
    if (error instanceof DirectoryNotFoundError) return false;
    throw error;
  }
}

const messageOf = (error: unknown): string => deployRefusalWords(error);

export function useDeployDialog(context: DeployContext | null, open: boolean) {
  const controlPlanes = useDeployControlPlanes();
  const [marker, setMarker] = useState<MarkerFile | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [remoteStages, setRemoteStages] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>(OTHER);
  const [other, setOther] = useState<{ controlPlane: string; stage: string }>({ controlPlane: "", stage: "" });
  const [chosenProject, setChosenProject] = useState<string | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [build, setBuild] = useState<BuildState>({ status: "building" });
  const [planState, setPlanState] = useState<PlanState>({ status: "idle" });
  const [run, setRun] = useState<RunState>({ status: "idle" });
  const abort = useRef<AbortController | null>(null);

  const block = useMemo(() => readDeployBlock(marker?.text ?? null), [marker]);
  const appDir = context ? pathDirname(context.application.manifestPath) : null;
  const appPath = marker && appDir ? applicationPathIn(marker, appDir) : null;

  // The marker, read on open.
  useEffect(() => {
    if (!open || !context || !appDir) return;
    let live = true;
    setMarker(null);
    setFatal(null);
    setRun({ status: "idle" });
    setFrom(null);
    setChosenProject(null);
    const adapter = context.adapter();
    if (!adapter) {
      setFatal("The workspace is not open.");
      return;
    }
    findMarker(adapter, context.rootDir, appDir).then(
      (found) => {
        if (live) setMarker(found);
      },
      (error: unknown) => {
        if (live) setFatal(messageOf(error));
      },
    );
    return () => {
      live = false;
    };
  }, [open, context, appDir]);

  const clientOf = useCallback(
    (address: string): DeployControlPlane | null => controlPlanes.find((entry) => sameControlPlane(entry.address, address)) ?? null,
    [controlPlanes],
  );

  // The block's project's stages at its control plane join the marker's own.
  useEffect(() => {
    setRemoteStages([]);
    const settings = block.settings;
    if (!open || !settings || block.problems.length > 0) return;
    const entry = clientOf(settings.controlPlane);
    if (!entry || !settings.project) return;
    const control = new AbortController();
    listStages(entry.client, settings.project, control.signal).then(
      (stages) => setRemoteStages(stages.map((stage) => stage.slug)),
      (error: unknown) => {
        if (!control.signal.aborted) setFatal(messageOf(error));
      },
    );
    return () => control.abort();
  }, [open, block, clientOf]);

  const environments = useMemo<EnvironmentChoice[]>(
    () => deployEnvironments(block.settings, remoteStages).map((env) => ({ ...env, key: `${env.stage ?? ""}` })),
    [block.settings, remoteStages],
  );

  // A marker with an environment starts on its first; one without, on "other".
  useEffect(() => {
    if (!open || marker === null) return;
    setSelected(environments.length > 0 ? environments[0]!.key : OTHER);
    setOther((prev) => ({ controlPlane: prev.controlPlane || controlPlanes[0]?.address || "", stage: prev.stage }));
    // Chosen when the marker is read, not again as the list of stages arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, marker]);

  const destination = useMemo<{ env: DeployEnvironment; project: string | null } | null>(() => {
    if (selected !== OTHER) {
      const env = environments.find((candidate) => candidate.key === selected);
      return env ? { env, project: chosenProject ?? env.project } : null;
    }
    if (other.controlPlane === "") return null;
    const stage = other.stage.trim() === "" ? null : other.stage.trim();
    const settings = block.settings;
    const project =
      settings !== undefined && sameControlPlane(settings.controlPlane, other.controlPlane)
        ? (stage !== null ? settings.stages[stage]?.project : undefined) ?? settings.project ?? null
        : null;
    return { env: { stage, controlPlane: other.controlPlane, project, mapped: false }, project: chosenProject ?? project };
  }, [selected, environments, other, block.settings, chosenProject]);

  const destinationClient = destination ? clientOf(destination.env.controlPlane) : null;

  // The archive, built once per open.
  useEffect(() => {
    if (!open || !context || marker === null) return;
    let live = true;
    setBuild({ status: "building" });
    void (async () => {
      try {
        const adapter = context.adapter();
        if (!adapter) throw new Error("The workspace is not open.");
        const archive = await packWorkspaceSource({
          rootDir: context.rootDir,
          entry: context.application.manifestPath,
          reader: adapterSource(adapter),
        });
        const git = context.storage === "folder" && isTauri() ? await readGitState(context.rootDir, archive.sources) : null;
        if (live) setBuild({ status: "ready", archive, commit: commitOf(git) });
      } catch (error) {
        if (live) setBuild({ status: "refused", message: messageOf(error) });
      }
    })();
    return () => {
      live = false;
    };
  }, [open, context, marker, block.telo, appPath]);

  // The other environments a deploy can copy from: those of the destination's control plane.
  const fromChoices = useMemo<FromChoice[]>(() => {
    if (!destination) return [];
    return environments
      .filter(
        (env) =>
          sameControlPlane(env.controlPlane, destination.env.controlPlane) &&
          !(env.stage === destination.env.stage && (env.project ?? null) === (destination.project ?? null)),
      )
      .map((env) => ({ key: env.key, label: env.stage ?? "default stage", stage: env.stage, project: env.project }));
  }, [environments, destination]);

  // What a deploy would create, read without sending anything that changes.
  useEffect(() => {
    if (!open || !context || !destinationClient || !destination || !appPath || marker === null || block.problems.length > 0) {
      setPlanState({ status: "idle" });
      return;
    }
    const control = new AbortController();
    setPlanState({ status: "reading" });
    const adapter = context.adapter();
    const markerDir = pathDirname(marker.path);
    const wanted: DeployDestination = { stage: destination.env.stage, project: destination.project };
    void (async () => {
      try {
        const plan = await planDeploy(destinationClient.client, {
          destination: wanted,
          application: { name: context.application.name, path: appPath },
          projectName: context.application.name,
          signal: control.signal,
          missingPaths: async (apps) => {
            if (!adapter) return [];
            const recorded = apps.flatMap((app) => (app.source.type === "workspace" && app.source.path !== null ? [app.source.path] : []));
            const missing: string[] = [];
            for (const path of recorded) if (!(await fileExists(adapter, pathJoin(markerDir, path, "telo.yaml")))) missing.push(path);
            return missing;
          },
        });
        const isolated = plan.environment ? await isolationOf(destinationClient.client, plan.environment.placement, control.signal) : null;
        if (!control.signal.aborted) setPlanState({ status: "ready", plan, isolated });
      } catch (error) {
        if (control.signal.aborted) return;
        setPlanState({
          status: "failed",
          message: messageOf(error),
          ...(error instanceof ProjectChoiceRequired ? { projects: error.projects } : {}),
        });
      }
    })();
    return () => control.abort();
  }, [open, context, destinationClient, destination, appPath, marker, block.problems.length]);

  const telo = context ? chooseDeployTelo(block.telo, appPath, context.editedTelo) : null;

  const blocker: string | null = useMemo(() => {
    if (block.problems.length > 0) return `telo-workspace.yaml cannot be read for deploying:\n${block.problems.join("\n")}`;
    if (from === null) {
      if (destinationClient && !destinationClient.client.versionTypes.includes("source")) {
        return `${destinationClient.name} does not take source versions, which is how Studio deploys a workspace. Upgrade it to a release that serves them.`;
      }
      if (telo === null) {
        return "Nothing says which telo to deploy on: no engine is serving this module and telo-workspace.yaml has no `telo:`. Write `telo: <version>` there.";
      }
      if (build.status === "refused") return build.message;
      if (build.status === "ready" && build.commit.state === "dirty") return dirtyWords(build.commit);
    }
    return null;
  }, [block.problems, from, build, destinationClient, telo]);

  const deploy = useCallback(async (): Promise<void> => {
    if (!context || !destination || !destinationClient || planState.status !== "ready" || !marker || appPath === null) return;
    const control = new AbortController();
    abort.current = control;
    const lines: string[] = [];
    const push = (line: string) => {
      lines.push(line);
      setRun({ status: "running", lines: [...lines] });
    };
    setRun({ status: "running", lines: [] });
    try {
      let source: Parameters<typeof runDeploy>[0]["source"];
      if (from !== null) {
        const choice = fromChoices.find((candidate) => candidate.key === from);
        if (!choice) throw new Error("The environment to deploy from is gone.");
        source = await fromEnvironment(destinationClient, choice, destination.project ?? planState.plan.project?.id ?? null, context.application.name, appPath, control.signal);
      } else {
        if (build.status !== "ready") throw new Error("The archive is not ready.");
        source = {
          type: "workspace",
          version: { digest: build.archive.digest, bytes: build.archive.bytes, provenance: provenanceOf(build.commit, appPath) },
        };
      }
      const adapter = context.adapter();
      const writeMarker = async (projectId: string): Promise<void> => {
        const edit = deployMarkerEdit(block.settings, { controlPlane: destination.env.controlPlane, stage: destination.env.stage }, projectId);
        if (!edit || !adapter) return;
        const withTelo = block.telo === undefined && telo?.source === "the version edited against" ? { ...edit, telo: telo.version } : edit;
        await adapter.writeFile(marker.path, writeDeployMarker(marker.text, withTelo));
        push(`wrote ${marker.path.slice(context.rootDir.length).replace(/^\//, "") || marker.path}`);
      };
      const outcome = await runDeploy({
        client: destinationClient.client,
        plan: planState.plan,
        destination: { stage: destination.env.stage, project: destination.project },
        source,
        telo: telo?.version,
        writeMarker,
        report: push,
        onEvent: (event: DeploymentEvent) => push(`${event.status}${event.message ? `  ${event.message}` : ""}${event.code ? `  (${event.code})` : ""}`),
        signal: control.signal,
      });
      for (const diagnostic of locateDiagnostics(outcome.deployment.error)) push(locatedWords(diagnostic));
      setRun({ status: "done", lines, outcome });
    } catch (error) {
      if (control.signal.aborted) {
        setRun({ status: "failed", lines, message: "Stopped following the deployment; it goes on where it was deployed." });
        return;
      }
      setRun({ status: "failed", lines, message: messageOf(error) });
    } finally {
      abort.current = null;
    }
  }, [context, destination, destinationClient, planState, marker, appPath, from, fromChoices, build, block, telo]);

  const stopFollowing = useCallback(() => abort.current?.abort(), []);

  return {
    controlPlanes,
    marker,
    block,
    fatal,
    environments,
    selected,
    select: setSelected,
    other,
    setOther,
    destination,
    destinationClient,
    appPath,
    build,
    from,
    setFrom,
    fromChoices,
    planState,
    chooseProject: setChosenProject,
    telo,
    blocker,
    run,
    deploy,
    stopFollowing,
    succeeded: run.status === "done" && succeeded(run.outcome.deployment),
  };
}

/** The environment a deploy copies from, with the project it lives in. */
async function fromEnvironment(
  entry: DeployControlPlane,
  choice: FromChoice,
  destinationProject: string | null,
  name: string,
  appPath: string,
  signal: AbortSignal,
): Promise<{ type: "environment"; project: Project; environment: Environment; stage: string | null }> {
  const projectId = choice.project ?? destinationProject;
  if (projectId === null) throw new Error(`${choice.label} names no project to deploy from.`);
  const project = (await entry.client.call("getProject", { path: { project: projectId }, signal })).body;
  const app = findApp(await listApps(entry.client, project.id, signal), { name, path: appPath });
  if (!app) throw new Error(`${name} is no app of project ${project.slug}, so there is nothing to deploy from.`);
  const { body } = await entry.client.call("lookup", { query: { project: project.id, stage: choice.stage ?? undefined, app: app.id }, signal });
  if (!body.environment) throw new Error(`${name} does not run in ${choice.label}.`);
  return { type: "environment", project, environment: body.environment, stage: body.stage?.slug ?? choice.stage };
}
