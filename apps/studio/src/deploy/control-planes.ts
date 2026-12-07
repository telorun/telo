import type { Access } from "@telorun/deploy-protocol";
import { useEffect, useMemo, useState } from "react";

import { useCloud } from "../cloud/context";
import { usePageControlPlane } from "../control-plane/context";
import { nativeTransport, type ControlPlaneTransport } from "../control-plane/control-plane-transport";
import type { ControlPlane } from "../control-plane/discovery";
import type { WorkspaceIdentity } from "../run/workspace-session";
import { DeployClient } from "./deploy-client";
import { deployRefusalWords } from "./deploy-refusals";

/** A signed-in control plane Studio can deploy to. */
export interface DeployControlPlane {
  address: string;
  name: string;
  client: DeployClient;
}

/** The deploy client of one signed-in control plane, over its transport; nothing where it serves no deploy API. */
export function deployControlPlaneOf(
  controlPlane: ControlPlane,
  identity: WorkspaceIdentity,
  transport: ControlPlaneTransport = nativeTransport,
): DeployControlPlane | null {
  if (!controlPlane.deploy) return null;
  return {
    address: controlPlane.address,
    name: controlPlane.name,
    client: new DeployClient(
      { address: controlPlane.address, name: controlPlane.name, api: controlPlane.deploy },
      identity.credentials(controlPlane.oauth.resource),
      transport.fetch,
    ),
  };
}

/** Whether a credential's access lets it deploy anywhere: a role above viewer
 *  (or one each project gives), at least one project and one stage reached. */
export function accessGrantsDeploy(access: Pick<Access, "role" | "projects" | "stages">): boolean {
  const role = access.role === null || access.role === "deployer" || access.role === "admin";
  return role && (access.projects === null || access.projects.length > 0) && (access.stages === null || access.stages.length > 0);
}

/** What Deploy to… and the Deployments tab say of a control plane that runs
 *  the user's apps but lets them deploy none. Telo Cloud is named only where
 *  this build has it. */
export function noDeployWords(name: string, cloudHere: boolean): string {
  return `${name} runs your apps while you try them.${cloudHere ? " To deploy one, use Telo Cloud." : ""}`;
}

export type AccessVerdict = { kind: "granted" } | { kind: "none" } | { kind: "failed"; message: string };

/** One `getAccess` per sign-in; a failure is asked again by the next reader. */
const verdicts = new WeakMap<WorkspaceIdentity, Map<string, Promise<AccessVerdict>>>();

/** What `getAccess` says the sign-in may do there; a refusal is the verdict's message. */
export function readDeployAccess(entry: DeployControlPlane, identity: WorkspaceIdentity): Promise<AccessVerdict> {
  let byAddress = verdicts.get(identity);
  if (!byAddress) {
    byAddress = new Map();
    verdicts.set(identity, byAddress);
  }
  const known = byAddress.get(entry.address);
  if (known) return known;
  const asked = entry.client.call("getAccess").then(
    ({ body }): AccessVerdict => (accessGrantsDeploy(body) ? { kind: "granted" } : { kind: "none" }),
    (error: unknown): AccessVerdict => {
      byAddress!.delete(entry.address);
      return { kind: "failed", message: `${entry.name}: ${deployRefusalWords(error)}` };
    },
  );
  byAddress.set(entry.address, asked);
  return asked;
}

export interface DeployHosts {
  /** The signed-in control planes whose access lets the caller deploy. */
  controlPlanes: DeployControlPlane[];
  /** Each signed-in one that lets the caller deploy nothing, and what to say of it. */
  withoutAccess: Array<{ address: string; words: string }>;
  /** Why a control plane's access could not be read. */
  failures: string[];
  /** Some signed-in control plane's access is still being read. */
  checking: boolean;
}

/**
 * The control planes Studio deploys to: the browser build's page control plane while signed in, and
 * every signed-in control plane of the desktop shell's list — each only once its `getAccess` says the
 * caller may deploy.
 */
export function useDeployHosts(): DeployHosts {
  const { state, identity, desktop } = usePageControlPlane();
  const cloud = useCloud();
  const cloudHere = cloud.session.status !== "unavailable" && cloud.session.status !== "loading";
  const controlPlane = state.status === "ready" ? state.controlPlane : null;
  const desktopEntries = desktop?.entries;
  const signedIn = useMemo(() => {
    const found: Array<[ControlPlane, WorkspaceIdentity, ControlPlaneTransport]> = [];
    if (controlPlane && identity) found.push([controlPlane, identity, nativeTransport]);
    for (const entry of desktopEntries ?? []) {
      if (entry.status === "ready") found.push([entry.controlPlane, entry.identity, entry.transport]);
    }
    return found.flatMap(([plane, held, transport]) => {
      const entry = deployControlPlaneOf(plane, held, transport);
      return entry ? [{ entry, identity: held }] : [];
    });
  }, [controlPlane, identity, desktopEntries]);

  const [answers, setAnswers] = useState(new Map<DeployControlPlane, AccessVerdict>());
  useEffect(() => {
    let live = true;
    const listed = signedIn.map(({ entry }) => entry);
    setAnswers((prev) => keepListed(prev, listed));
    for (const { entry, identity: held } of signedIn) {
      void readDeployAccess(entry, held).then((verdict) => {
        if (live) setAnswers((prev) => keepListed(prev, listed).set(entry, verdict));
      });
    }
    return () => {
      live = false;
    };
  }, [signedIn]);

  return useMemo(
    () => deployHostsOf(signedIn.map(({ entry }) => entry), answers, cloudHere),
    [signedIn, answers, cloudHere],
  );
}

/** The verdicts of the control planes still listed, in a new map: one for a
 *  list the user has since changed is dropped, so the map is bounded by the list. */
export function keepListed(
  verdicts: ReadonlyMap<DeployControlPlane, AccessVerdict>,
  listed: readonly DeployControlPlane[],
): Map<DeployControlPlane, AccessVerdict> {
  return new Map([...verdicts].filter(([entry]) => listed.includes(entry)));
}

/** The signed-in control planes sorted by what their access said: deployed
 *  to, said to run apps only, refused, or still being asked. */
export function deployHostsOf(
  signedIn: readonly DeployControlPlane[],
  verdicts: ReadonlyMap<DeployControlPlane, AccessVerdict>,
  cloudHere: boolean,
): DeployHosts {
  const hosts: DeployHosts = { controlPlanes: [], withoutAccess: [], failures: [], checking: false };
  for (const entry of signedIn) {
    const verdict = verdicts.get(entry);
    if (!verdict) hosts.checking = true;
    else if (verdict.kind === "granted") hosts.controlPlanes.push(entry);
    else if (verdict.kind === "none") hosts.withoutAccess.push({ address: entry.address, words: noDeployWords(entry.name, cloudHere) });
    else hosts.failures.push(verdict.message);
  }
  return hosts;
}

/** The control planes Studio may deploy to (`useDeployHosts`). */
export function useDeployControlPlanes(): DeployControlPlane[] {
  return useDeployHosts().controlPlanes;
}
