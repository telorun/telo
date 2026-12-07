import { Loader2 } from "lucide-react";
import { useEffect, useRef } from "react";

import { usePageControlPlane } from "../../control-plane/context";
import { useDeployHosts } from "../../deploy/control-planes";
import { sameControlPlane } from "../../deploy/deploy-block";

import { creationWords } from "../../deploy/deploy-flow";
import { NOT_ISOLATED_NOTICE } from "../../deploy/deploy-isolation";
import type { WorkspaceCommit } from "../../deploy/workspace-commit";
import { OTHER, useDeployDialog, type DeployContext } from "../../deploy/use-deploy-dialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

interface DeployToDialogProps {
  context: DeployContext | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the Deployments tab, where what runs is. */
  onOpenDeployments: () => void;
}

const WORKSPACE = "__workspace";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}

/**
 * Deploy to…: the environments of the workspace's `telo-workspace.yaml` (or a control plane and stage
 * named here, which a first deploy writes into it), what would be created there, where the code comes
 * from, and the deployment followed to its end. Targets, tokens and removing an app stay in the CLI.
 */
export function DeployToDialog({ context, open, onOpenChange, onOpenDeployments }: DeployToDialogProps) {
  const d = useDeployDialog(context, open);
  const running = d.run.status === "running";
  const finished = d.run.status === "done" || d.run.status === "failed";
  const plan = d.planState.status === "ready" ? d.planState.plan : null;
  const creates = plan ? creationWords(plan.creation) : [];
  const writes = plan && d.marker && d.destination && !finished ? d.marker.path : null;
  const ready =
    plan !== null && d.blocker === null && !running && (d.from !== null || d.build.status === "ready") && d.destinationClient !== null;

  // On the desktop, a control plane the workspace names that the shell does not list opens the Add
  // window with its address filled in — once per opening, and nothing is sent to it first.
  const { desktop } = usePageControlPlane();
  const hosts = useDeployHosts();
  const wanted = d.destination && !d.destinationClient ? d.destination.env.controlPlane : null;
  const wantedWithoutAccess =
    wanted === null ? null : (hosts.withoutAccess.find((host) => sameControlPlane(host.address, wanted)) ?? null);
  const listed = wanted !== null && desktop !== null ? desktop.entries.find((entry) => sameControlPlane(entry.address, wanted)) ?? null : null;
  const offered = useRef(new Set<string>());
  useEffect(() => {
    if (!open) offered.current.clear();
  }, [open]);
  useEffect(() => {
    if (!open || !desktop || wanted === null || listed !== null || offered.current.has(wanted)) return;
    offered.current.add(wanted);
    desktop.add(wanted);
  }, [open, desktop, wanted, listed]);

  return (
    <Dialog open={open} onOpenChange={(next) => (running ? undefined : onOpenChange(next))}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Deploy {context?.application.name ?? ""} to…</DialogTitle>
          <DialogDescription>
            Deploys to a stage of a server you are signed in to. Targets, tokens and removing an app stay in the CLI.
          </DialogDescription>
        </DialogHeader>

        {d.fatal && <p className="whitespace-pre-wrap text-sm text-destructive">{d.fatal}</p>}
        {hosts.withoutAccess.map((host) => (
          <p key={host.address} className="text-sm text-muted-foreground">
            {host.words}
          </p>
        ))}
        {hosts.failures.map((failure) => (
          <p key={failure} className="whitespace-pre-wrap text-sm text-destructive">
            {failure}
          </p>
        ))}
        {d.controlPlanes.length === 0 && d.environments.length === 0 && hosts.checking && (
          <p className="text-sm text-muted-foreground">Checking where you may deploy…</p>
        )}
        {d.controlPlanes.length === 0 &&
          d.environments.length === 0 &&
          !hosts.checking &&
          hosts.withoutAccess.length === 0 &&
          hosts.failures.length === 0 && (
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">Sign in to a server to deploy to it.</p>
              {desktop && (
                <Button variant="outline" size="sm" onClick={() => desktop.add()}>
                  Add server…
                </Button>
              )}
            </div>
          )}

        {d.marker && (d.controlPlanes.length > 0 || d.environments.length > 0) && !finished && (
          <div className="space-y-3">
            <Field label="Environment">
              <Select value={d.selected} onValueChange={d.select} disabled={running}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {d.environments.map((env) => (
                    <SelectItem key={env.key} value={env.key}>
                      {env.stage ?? "default stage"} — {env.controlPlane}
                    </SelectItem>
                  ))}
                  <SelectItem value={OTHER}>
                    {d.environments.length > 0 ? "Another server or stage…" : "A server and stage…"}
                  </SelectItem>
                </SelectContent>
              </Select>
            </Field>

            {d.selected === OTHER && (
              <div className="grid grid-cols-2 gap-2">
                <Field label="Server">
                  <Select value={d.other.controlPlane} onValueChange={(value) => d.setOther({ ...d.other, controlPlane: value })} disabled={running}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Choose" />
                    </SelectTrigger>
                    <SelectContent>
                      {d.controlPlanes.map((entry) => (
                        <SelectItem key={entry.address} value={entry.address}>
                          {entry.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Stage">
                  <Input
                    value={d.other.stage}
                    placeholder="the default stage"
                    onChange={(event) => d.setOther({ ...d.other, stage: event.target.value })}
                    disabled={running}
                    aria-label="Stage"
                  />
                </Field>
              </div>
            )}

            {d.destination && !d.destinationClient && (
              <div className="flex items-center justify-between gap-2">
                <p className={wantedWithoutAccess ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
                  {wantedWithoutAccess
                    ? wantedWithoutAccess.words
                    : listed?.status === "failed"
                      ? listed.message
                      : `You are not signed in to ${d.destination.env.controlPlane}. Studio deploys only where you are signed in.`}
                </p>
                {desktop && !wantedWithoutAccess && listed?.status !== "discovering" && (
                  <Button variant="outline" size="sm" onClick={() => desktop.add(d.destination!.env.controlPlane)}>
                    {listed ? "Sign In" : "Add server…"}
                  </Button>
                )}
              </div>
            )}

            <Field label="Deploy">
              <Select value={d.from ?? WORKSPACE} onValueChange={(value) => d.setFrom(value === WORKSPACE ? null : value)} disabled={running}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={WORKSPACE}>This workspace</SelectItem>
                  {d.fromChoices.map((choice) => (
                    <SelectItem key={choice.key} value={choice.key}>
                      What {choice.label} runs
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            {d.from === null && (
              <p className="text-xs text-muted-foreground" data-testid="deploy-source">
                {d.build.status === "building" && "Packing the workspace…"}
                {d.build.status === "ready" && sourceLine(d.build.commit, d.build.archive.digest)}
              </p>
            )}
            {d.telo && (
              <p className="text-xs text-muted-foreground">
                telo {d.telo.version} ({d.telo.source === "the version edited against" ? "the version this module is edited against" : d.telo.source})
              </p>
            )}

            {d.blocker && <p className="whitespace-pre-wrap text-sm text-destructive">{d.blocker}</p>}

            {d.planState.status === "reading" && <p className="text-xs text-muted-foreground">Reading what is there…</p>}
            {d.planState.status === "failed" && (
              <div className="space-y-2">
                <p className="whitespace-pre-wrap text-sm text-destructive">{d.planState.message}</p>
                {d.planState.projects?.map((project) => (
                  <Button key={project.id} variant="outline" size="sm" onClick={() => d.chooseProject(project.id)}>
                    Use project {project.name}
                  </Button>
                ))}
              </div>
            )}
            {plan && (
              <div className="space-y-1 text-sm">
                {creates.length > 0 ? (
                  <p>Creates {creates.join(", ")}.</p>
                ) : (
                  <p className="text-muted-foreground">Everything it deploys into exists already.</p>
                )}
                {writes && d.destination && (
                  <p className="text-muted-foreground">Records where it deploys in {writes.split("/").pop()}.</p>
                )}
                {d.planState.status === "ready" && d.planState.isolated === false && (
                  <p className="text-amber-700 dark:text-amber-300">{NOT_ISOLATED_NOTICE}</p>
                )}
              </div>
            )}
          </div>
        )}

        {d.run.status !== "idle" && (
          <div className="space-y-2">
            <pre className="max-h-48 overflow-auto rounded bg-muted p-2 text-xs" data-testid="deploy-progress">
              {d.run.lines.join("\n")}
            </pre>
            {d.run.status === "failed" && <p className="whitespace-pre-wrap text-sm text-destructive">{d.run.message}</p>}
            {d.run.status === "done" && (
              <p className={d.succeeded ? "text-sm" : "text-sm text-destructive"}>
                {d.succeeded
                  ? `Deployed: ${d.run.outcome.deployment.id} is healthy${d.run.outcome.located.environment.url ? ` at ${d.run.outcome.located.environment.url}` : ""}.`
                  : `The deployment ${d.run.outcome.deployment.status}${d.run.outcome.deployment.error ? `: ${d.run.outcome.deployment.error.message} (${d.run.outcome.deployment.error.code})` : "."}`}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          {running ? (
            <Button variant="outline" onClick={d.stopFollowing}>
              Stop following
            </Button>
          ) : finished ? (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  onOpenChange(false);
                  onOpenDeployments();
                }}
              >
                Open Deployments
              </Button>
              <Button onClick={() => onOpenChange(false)}>Close</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button onClick={() => void d.deploy()} disabled={!ready}>
                {d.planState.status === "reading" || d.build.status === "building" ? <Loader2 className="animate-spin" /> : null}
                Deploy
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function sourceLine(commit: WorkspaceCommit, digest: string): string {
  switch (commit.state) {
    case "clean":
      return `From commit ${commit.commit.slice(0, 12)}, nothing changed.`;
    case "dirty":
      return `From commit ${commit.commit.slice(0, 12)}, with ${commit.dirtyTotal} changed.`;
    case "no-repository":
      return `Not in a git repository; deployed by its content ${digest.slice(0, 19)}.`;
    case "browser":
      return `Not from git: deployed by its content ${digest.slice(0, 19)}.`;
  }
}
