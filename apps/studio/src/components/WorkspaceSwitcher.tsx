import { Check, ChevronDown, Cloud, FolderOpen, HardDrive, LogIn, Server, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useCloud } from "../cloud/context";
import { loadWorkingCopyIndex, type WorkingCopyEntry } from "../cloud/working-copy-index";
import { pathBasename } from "../loader/paths";
import type { ControlPlaneBinding } from "../run";
import type { WorkspaceControlPlane } from "../control-plane/workspace-control-planes";
import { browserWorkspaceHasFiles } from "../storage";
import { CopyToCloudProjectDialog } from "./cloud/CopyToCloudProjectDialog";
import { NewCloudProjectDialog } from "./cloud/NewCloudProjectDialog";
import { OpenCloudProjectDialog } from "./cloud/OpenCloudProjectDialog";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

/** Which workspace is open, by the backend that holds it. */
export type OpenWorkspaceKind =
  | { kind: "cloud"; projectId: string; name: string }
  | { kind: "browser" }
  | { kind: "folder"; rootDir: string };

export interface WorkspaceSwitcherProps {
  current: OpenWorkspaceKind | null;
  /** Offer the browser workspace while it is still empty — where it is the
   *  only local workspace there is. */
  alwaysOfferBrowserWorkspace: boolean;
  onOpenBrowserWorkspace: () => void;
  /** Opens a Telo Cloud working copy already on this device. */
  onOpenWorkingCopy: (projectId: string) => void;
  /** Opens a directory picker; absent where the environment has none. */
  onOpenFolder?: () => void;
  onClose: () => void;
  /** Where the open workspace runs, and the change to it; absent with no
   *  workspace open, or before its entry is read. */
  runOn?: RunOnMenu;
  /** Whether a refresh wakes this workspace's suspended session by itself;
   *  absent where no session is held (Edit only). */
  resume?: { auto: boolean; onChange: (auto: boolean) => void };
}

export interface RunOnMenu {
  /** The chosen one's key; null for Edit only. */
  current: string | null;
  options: WorkspaceControlPlane[];
  onChoose: (binding: ControlPlaneBinding | null) => void;
  /** Opens the Add a server window (desktop). */
  onAddServer?: () => void;
  /** Agent beside the session (on) or none (Manual). */
  agent: {
    on: boolean;
    onChange: (on: boolean) => void;
    /** The notice shown beside the toggle while the session's agent is unavailable. */
    warning?: string;
  };
}

const BROWSER_WORKSPACE_LABEL = "Browser workspace";

function labelOf(current: OpenWorkspaceKind | null): string {
  if (!current) return "Open workspace";
  if (current.kind === "cloud") return current.name;
  if (current.kind === "browser") return BROWSER_WORKSPACE_LABEL;
  return pathBasename(current.rootDir) || current.rootDir;
}

/** The top bar's workspace menu: where the open workspace runs (**Run on**,
 *  with Agent beside it), every workspace this device can open without asking
 *  anything — the browser-stored one and the Telo Cloud working copies it
 *  holds — beside the two that ask, and closing the open one. */
export function WorkspaceSwitcher({
  current,
  alwaysOfferBrowserWorkspace,
  onOpenBrowserWorkspace,
  onOpenWorkingCopy,
  onOpenFolder,
  onClose,
  runOn,
  resume,
}: WorkspaceSwitcherProps) {
  const cloud = useCloud();
  const [cloudDialogOpen, setCloudDialogOpen] = useState(false);
  const [copyDialogOpen, setCopyDialogOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  // Read when the menu opens: both lists live in storage other code writes.
  const [workingCopies, setWorkingCopies] = useState<WorkingCopyEntry[]>([]);
  const [browserWorkspaceStored, setBrowserWorkspaceStored] = useState(false);

  function refresh(open: boolean) {
    if (!open) return;
    setWorkingCopies(loadWorkingCopyIndex());
    setBrowserWorkspaceStored(browserWorkspaceHasFiles());
  }

  const browserCurrent = current?.kind === "browser";
  const offerBrowser = alwaysOfferBrowserWorkspace || browserWorkspaceStored || browserCurrent;
  const signedIn = cloud.session.status === "signedIn";
  // Open from Telo Cloud… is where a signed-out user signs in to Cloud.
  const cloudHere = signedIn || cloud.session.status === "anonymous";
  const CurrentIcon =
    current?.kind === "cloud" ? Cloud : current?.kind === "browser" ? HardDrive : FolderOpen;

  return (
    <>
      <DropdownMenu onOpenChange={refresh}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" data-tooltip="Switch workspace">
            <CurrentIcon />
            <span className="max-w-40 truncate max-md:hidden">{labelOf(current)}</span>
            <ChevronDown className="max-md:hidden" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-96 w-64 overflow-y-auto">
          {/* Phone width shows the trigger as an icon, so the name is said here. */}
          {current && (
            <>
              <DropdownMenuLabel className="truncate md:hidden">{labelOf(current)}</DropdownMenuLabel>
              <DropdownMenuSeparator className="md:hidden" />
            </>
          )}
          {current && runOn && (
            <>
              <RunOnSection runOn={runOn} />
              {resume && runOn.current !== null && (
                <DropdownMenuCheckboxItem
                  checked={resume.auto}
                  onCheckedChange={(checked) => resume.onChange(checked === true)}
                  data-tooltip="When the page is refreshed, wake this workspace's suspended session. Off, it stays suspended until you run an application."
                >
                  Resume session on refresh
                </DropdownMenuCheckboxItem>
              )}
              <DropdownMenuSeparator />
            </>
          )}
          {(offerBrowser || workingCopies.length > 0) && (
            <>
              <DropdownMenuLabel>On this device</DropdownMenuLabel>
              {offerBrowser && (
                <DropdownMenuItem disabled={browserCurrent} onSelect={onOpenBrowserWorkspace}>
                  <HardDrive />
                  <span className="min-w-0 flex-1 truncate">{BROWSER_WORKSPACE_LABEL}</span>
                  {browserCurrent && <Check />}
                </DropdownMenuItem>
              )}
              {workingCopies.map((entry) => {
                const isCurrent =
                  current?.kind === "cloud" && current.projectId === entry.projectId;
                return (
                  <DropdownMenuItem
                    key={entry.projectId}
                    disabled={isCurrent}
                    onSelect={() => onOpenWorkingCopy(entry.projectId)}
                  >
                    <Cloud />
                    <span className="min-w-0 flex-1 truncate">{entry.projectName}</span>
                    {isCurrent && <Check />}
                  </DropdownMenuItem>
                );
              })}
              <DropdownMenuSeparator />
            </>
          )}
          {onOpenFolder && (
            <DropdownMenuItem onSelect={onOpenFolder}>Open folder…</DropdownMenuItem>
          )}
          {cloudHere && (
            <DropdownMenuItem onSelect={() => setCloudDialogOpen(true)}>
              Open from Telo Cloud…
            </DropdownMenuItem>
          )}
          {signedIn && (
            <DropdownMenuItem onSelect={() => setNewProjectOpen(true)}>
              New Telo Cloud project…
            </DropdownMenuItem>
          )}
          {signedIn && browserCurrent && browserWorkspaceStored && (
            <DropdownMenuItem onSelect={() => setCopyDialogOpen(true)}>
              Copy to Telo Cloud project…
            </DropdownMenuItem>
          )}
          {current && (
            <>
              {(onOpenFolder || cloudHere) && <DropdownMenuSeparator />}
              <DropdownMenuItem onSelect={onClose}>Close workspace</DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <OpenCloudProjectDialog
        open={cloudDialogOpen}
        onOpenChange={setCloudDialogOpen}
        onNewProject={() => setNewProjectOpen(true)}
      />
      <NewCloudProjectDialog open={newProjectOpen} onOpenChange={setNewProjectOpen} />
      <CopyToCloudProjectDialog open={copyDialogOpen} onOpenChange={setCopyDialogOpen} />
    </>
  );
}

/** **Run on**: each place the workspace can run, with its sign-in and removal
 *  in a submenu, **Add server…**, **Edit only**, and the Agent toggle. */
function RunOnSection({ runOn }: { runOn: RunOnMenu }) {
  const editOnly = runOn.current === null;
  return (
    <>
      <DropdownMenuLabel>Run on</DropdownMenuLabel>
      {runOn.options.map((option) => {
        const chosen = option.key === runOn.current;
        const label = (
          <>
            <Server />
            <span className="min-w-0 flex-1 truncate">{option.name}</span>
            {chosen && <Check />}
          </>
        );
        const accountActions = option.signIn || option.signOut || option.remove;
        if (!accountActions) {
          return (
            <DropdownMenuItem key={option.key} onSelect={() => !chosen && runOn.onChoose(option.binding)}>
              {label}
            </DropdownMenuItem>
          );
        }
        return (
          <DropdownMenuSub key={option.key}>
            <DropdownMenuSubTrigger data-tooltip={option.problem ?? undefined}>{label}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem disabled={chosen} onSelect={() => runOn.onChoose(option.binding)}>
                Run here
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {option.signIn && (
                <DropdownMenuItem disabled={option.busy} onSelect={option.signIn}>
                  <LogIn /> Sign In
                </DropdownMenuItem>
              )}
              {option.signOut && <DropdownMenuItem onSelect={option.signOut}>Sign out</DropdownMenuItem>}
              {option.remove && <DropdownMenuItem onSelect={option.remove}>Remove from Studio</DropdownMenuItem>}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      })}
      {runOn.onAddServer && <DropdownMenuItem onSelect={runOn.onAddServer}>Add server…</DropdownMenuItem>}
      <DropdownMenuItem
        onSelect={() => !editOnly && runOn.onChoose(null)}
        data-tooltip="Nothing is contacted: you edit here, and nothing runs."
      >
        <HardDrive />
        <span className="min-w-0 flex-1 truncate">Edit only</span>
        {editOnly && <Check />}
      </DropdownMenuItem>
      <DropdownMenuCheckboxItem
        checked={!editOnly && runOn.agent.on}
        disabled={editOnly}
        onCheckedChange={(checked) => runOn.agent.onChange(checked === true)}
        data-tooltip={
          runOn.agent.on && runOn.agent.warning
            ? runOn.agent.warning
            : "The authoring agent beside your applications. Off, the workspace runs them with no agent."
        }
      >
        <span className="min-w-0 flex-1">Agent</span>
        {runOn.agent.on && runOn.agent.warning && (
          <TriangleAlert aria-label="The agent is unavailable" className="size-4 shrink-0 text-amber-600" />
        )}
      </DropdownMenuCheckboxItem>
    </>
  );
}
