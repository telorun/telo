import { useEffect, useState } from "react";
import type { CloudProject } from "../../cloud/api";
import { useCloud } from "../../cloud/context";
import { repositoryRefusalMessage } from "../../cloud/refusal-messages";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";

interface OpenCloudProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Leaves this dialog for the one that creates a project. */
  onNewProject: () => void;
}

/** "Open from Telo Cloud": the signed-in user's projects, and the way to a new one. */
export function OpenCloudProjectDialog({
  open,
  onOpenChange,
  onNewProject,
}: OpenCloudProjectDialogProps) {
  const cloud = useCloud();
  const { api } = cloud;
  const [projects, setProjects] = useState<CloudProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const signedIn = cloud.session.status === "signedIn";
  useEffect(() => {
    if (!open || !signedIn) return;
    let stopped = false;
    setProjects(null);
    setError(null);
    api.listProjects().then(
      (list) => {
        if (!stopped) setProjects(list);
      },
      (err: unknown) => {
        if (!stopped) setError(repositoryRefusalMessage(err));
      },
    );
    return () => {
      stopped = true;
    };
  }, [api, open, signedIn]);

  async function handleOpen(project: CloudProject) {
    setOpening(project.id);
    setError(null);
    const result = await cloud.openProject(project);
    setOpening(null);
    if (result.ok) onOpenChange(false);
    else setError(result.message);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Open from Telo Cloud</DialogTitle>
          <DialogDescription>
            A project is copied to this device. Your edits stay here until you commit them.
          </DialogDescription>
        </DialogHeader>
        {!signedIn && (
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">Your Telo Cloud projects are listed once you sign in.</p>
            <Button variant="outline" size="sm" onClick={cloud.signIn}>
              Sign in to Telo Cloud
            </Button>
          </div>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        {signedIn && !projects && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
        {projects?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            You have no projects in this organization yet.
          </p>
        )}
        {projects && projects.length > 0 && (
          <ul className="max-h-80 space-y-1 overflow-y-auto">
            {projects.map((project) => (
              <li key={project.id}>
                <button
                  type="button"
                  disabled={opening !== null}
                  onClick={() => void handleOpen(project)}
                  className="flex w-full items-center gap-2 rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-50"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{project.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {project.slug}
                    </span>
                  </span>
                  {opening === project.id ? (
                    <span className="text-xs text-muted-foreground">Opening…</span>
                  ) : (
                    <Badge variant="outline">{project.effectiveRole}</Badge>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={opening !== null}
            onClick={() => {
              onOpenChange(false);
              onNewProject();
            }}
          >
            New project…
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
