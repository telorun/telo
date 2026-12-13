import {
  ArrowUp,
  Menu,
  RefreshCw,
  MessageSquare,
  Monitor,
  Moon,
  MoreVertical,
  Redo2,
  Settings,
  Sun,
  Undo2,
} from "lucide-react";
import type { ParsedManifest, Workspace } from "../model";
import type { WorkspaceSessionState } from "../run";
import { SessionStatusChip, sessionRetryable } from "../run/ui/SessionStatusChip";
import { FOCUS_COMPOSER_LABEL } from "../agent";
import { type ThemePreference, useColorModeControls } from "../theme/color-mode";
import { getModuleFiles, summarizeFiles } from "../diagnostics-aggregate";
import { DiagnosticBadge } from "./diagnostics/DiagnosticBadge";
import { useDiagnosticsState } from "./diagnostics/DiagnosticsContext";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import type { TeloLanguage } from "../hooks/useLanguageSession";
import { TeloVersionControl } from "./TeloVersionControl";
import { CloudAccountControl } from "./cloud/CloudAccountControl";
import { ControlPlaneAccountControl, type ControlPlaneAccountProps } from "./ControlPlaneAccountControl";
import { TopBarProductSwitcher } from "./ProductSwitcher";
import { WorkspaceSwitcher, type WorkspaceSwitcherProps } from "./WorkspaceSwitcher";
import studioMark from "./telo-studio-mark.svg";

/** Workspace-global chrome only. Running belongs to one Application, so its
 *  trigger, status and history live in that module's own view-tab strip — a
 *  Run button here read as global and said nothing about which app it started. */
interface TopBarProps {
  workspace: Workspace | null;
  activeManifest: ParsedManifest | null;
  workspaceSwitcher: WorkspaceSwitcherProps;
  /** The account of the workspace's control plane. */
  account: ControlPlaneAccountProps;
  /** Opens the sidebar drawer; the button exists at phone width only. */
  onOpenNav?: () => void;
  onOpenSettings: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  /** The workspace's session, shown whatever its state; absent where the
   *  workspace has none (Edit only, or no workspace). */
  session?: WorkspaceSessionState | null;
  /** The run bar beside Run says the session's state right now, so the
   *  workspace header leaves it out; it stays wherever the run bar does not. */
  sessionShownByRunBar?: boolean;
  /** Opens the session again after it could not be had or a sync failed. */
  onRetrySession?: () => void;
  /** Upgrades every outdated import across the workspace's modules. Absent
   *  where nothing may be written or nothing is outdated. */
  importUpgrade?: { count: number; busy: boolean; onUpgrade: () => void };
  /** Toggle the authoring-agent chat side panel. */
  onToggleChat?: () => void;
  chatOpen?: boolean;
  /** The telo version the active module is edited against; null until the
   *  workspace's language session is up. */
  teloLanguage?: TeloLanguage | null;
}

export function TopBar({
  workspace,
  activeManifest,
  workspaceSwitcher,
  account,
  onOpenNav,
  onOpenSettings,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  session,
  sessionShownByRunBar = false,
  onRetrySession,
  importUpgrade,
  onToggleChat,
  chatOpen,
  teloLanguage,
}: TopBarProps) {
  const label = activeManifest?.metadata.name ?? (workspace ? "(no module selected)" : "");
  const diagState = useDiagnosticsState();
  const topBarSummary = activeManifest
    ? summarizeFiles(diagState, getModuleFiles(activeManifest))
    : null;
  // What is open below the workspace: the module and the telo it is edited
  // against. Beside the workspace menu, or on a row of its own at phone width.
  const moduleContext = (
    <>
      {workspace && (
        <>
          <span className="truncate text-zinc-700 dark:text-zinc-300">{label}</span>
          <DiagnosticBadge summary={topBarSummary} size="sm" stopPropagation={false} />
        </>
      )}
      {teloLanguage && <TeloVersionControl language={teloLanguage} />}
    </>
  );
  return (
    <>
    <div className="flex h-10 shrink-0 items-center border-b border-zinc-200 bg-white px-4 text-sm max-md:px-2 dark:border-zinc-800 dark:bg-zinc-950">
      {onOpenNav && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="mr-1 md:hidden"
          onClick={onOpenNav}
          data-tooltip="Files and modules"
          aria-label="Files and modules"
        >
          <Menu />
        </Button>
      )}
      <span className="flex shrink-0 items-center gap-2 font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
        <img src={studioMark} alt="" className="size-6" />
        <span>
          Telo <span className="text-brand">Studio</span>
        </span>
      </span>

      <div className="mx-3 flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-zinc-500 max-md:mx-1 dark:text-zinc-400">
        <WorkspaceSwitcher {...workspaceSwitcher} />
        <div className="flex min-w-0 items-center gap-2 max-md:hidden">{moduleContext}</div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <div className="flex items-center gap-1 max-md:hidden">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onUndo}
            disabled={!canUndo}
            data-tooltip="Undo"
            aria-label="Undo"
          >
            <Undo2 />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onRedo}
            disabled={!canRedo}
            data-tooltip="Redo"
            aria-label="Redo"
          >
            <Redo2 />
          </Button>
          <ThemeToggleButton />
        </div>
        <EditMenu onUndo={onUndo} onRedo={onRedo} canUndo={canUndo} canRedo={canRedo} />
        {session && !sessionShownByRunBar && <SessionStatusChip session={session} />}
        {session && onRetrySession && sessionRetryable(session) && (
          <Button variant="outline" size="sm" onClick={onRetrySession} data-tooltip="Try the workspace's session again">
            <RefreshCw className="size-3.5" />
            <span className="max-md:hidden">Try again</span>
          </Button>
        )}
        {importUpgrade && (
          <Button
            variant="ghost"
            size="sm"
            onClick={importUpgrade.onUpgrade}
            disabled={importUpgrade.busy}
            data-tooltip={`Upgrade ${importUpgrade.count} outdated ${importUpgrade.count === 1 ? "import" : "imports"} across the workspace`}
            aria-label="Upgrade imports"
          >
            <ArrowUp className="size-4" />
            <span className="max-md:hidden">Upgrade imports</span>
          </Button>
        )}
        {onToggleChat && (
          <Button
            variant={chatOpen ? "secondary" : "ghost"}
            size="sm"
            onClick={onToggleChat}
            data-tooltip={`Authoring agent — ${FOCUS_COMPOSER_LABEL} opens it and focuses the composer`}
            aria-label="Authoring agent"
          >
            <MessageSquare className="size-4" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onOpenSettings}
          data-tooltip="Settings"
          aria-label="Settings"
        >
          <Settings />
        </Button>
        <TopBarProductSwitcher />
        <ControlPlaneAccountControl {...account} />
        <CloudAccountControl />
      </div>
    </div>
    {(workspace || teloLanguage) && (
      <div className="flex h-8 shrink-0 items-center gap-2 overflow-hidden border-b border-zinc-200 bg-white px-3 text-sm text-zinc-500 md:hidden dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
        {moduleContext}
      </div>
    )}
    </>
  );
}

/** Undo, Redo and the theme, folded into one menu at phone width. */
function EditMenu({
  onUndo,
  onRedo,
  canUndo,
  canRedo,
}: Pick<TopBarProps, "onUndo" | "onRedo" | "canUndo" | "canRedo">) {
  const { preference, setPreference } = useColorModeControls();
  const ThemeIcon = PREFERENCE_ICON[preference];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="md:hidden"
          data-tooltip="Undo, redo and theme"
          aria-label="Undo, redo and theme"
        >
          <MoreVertical />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem disabled={!canUndo} onSelect={onUndo}>
          <Undo2 />
          Undo
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canRedo} onSelect={onRedo}>
          <Redo2 />
          Redo
        </DropdownMenuItem>
        <DropdownMenuItem
          // Stays open: the theme cycles, and one tap rarely lands on the wanted one.
          onSelect={(event) => {
            event.preventDefault();
            setPreference(NEXT_PREFERENCE[preference]);
          }}
        >
          <ThemeIcon />
          Theme: {preference}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NEXT_PREFERENCE: Record<ThemePreference, ThemePreference> = {
  system: "light",
  light: "dark",
  dark: "system",
};
const PREFERENCE_ICON: Record<ThemePreference, typeof Monitor> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
};

/** Cycles the editor's color mode: system → light → dark. */
function ThemeToggleButton() {
  const { preference, setPreference } = useColorModeControls();
  const Icon = PREFERENCE_ICON[preference];
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={() => setPreference(NEXT_PREFERENCE[preference])}
      data-tooltip={`Theme: ${preference} (click to change)`}
      aria-label={`Theme: ${preference}`}
    >
      <Icon />
    </Button>
  );
}
