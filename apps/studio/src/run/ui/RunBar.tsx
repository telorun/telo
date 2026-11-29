import { ChevronDown, PanelBottom, Play, Server, Square } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { isRunLive, useRun } from "../context";
import { programEnd } from "../program-end";
import { RunStatusChip } from "./RunStatusChip";
import { SessionStatusChip, runBarShowsSession, sessionUnavailableReason } from "./SessionStatusChip";
import { useElapsed } from "./use-elapsed";

interface RunBarProps {
  /** The Application this pane runs. */
  appPath: string;
  /** Active runner from settings, or null when none is selected. */
  runnerName: string | null;
  /** Start this Application in the workspace's session. */
  onRun: () => void;
  onOpenSettings: () => void;
}

/** Run controls, docked at the right end of the module's own view-tab strip: the
 *  runner the workspace's session lives on, the trigger, the live status (the
 *  session's own while it is not up), and the toggle for the output dock. Living in this strip is the point — it is the module's
 *  scope, and it already holds the Variables tab that configures the run. The
 *  environment is NOT named here: there is exactly one per Application, so a
 *  chip for it mimicked a selector over a constant. */
export function RunBar({
  appPath,
  runnerName,
  onRun,
  onOpenSettings,
}: RunBarProps) {
  const {
    runsForApp,
    liveRunForApp,
    selectedRunForApp,
    isStartingApp,
    blockerForApp,
    stopRun,
    selectRun,
    clearRunsForApp,
    dockForApp,
    dockHasContent,
    setDockOpen,
    session,
  } = useRun();

  const runs = runsForApp(appPath);
  const liveRun = liveRunForApp(appPath);
  const shownRun = selectedRunForApp(appPath);
  const dock = dockForApp(appPath);
  const starting = isStartingApp(appPath);
  const blocker = blockerForApp(appPath);
  const liveEnd = liveRun ? programEnd(liveRun) : null;
  const elapsed = useElapsed(liveRun?.startedAt ?? null, liveEnd?.endedAt);
  const hasHistory = runs.some((r) => !isRunLive(r.status));
  const hasOutput = dockHasContent(appPath);
  const unavailable = session ? sessionUnavailableReason(session) : null;
  const runNote = unavailable ? `Can't run: the workspace's session is unavailable — ${unavailable}` : null;

  return (
    <div className="flex min-w-0 items-center gap-1">
      <button
        type="button"
        onClick={onOpenSettings}
        title={runnerName ? `Runner: ${runnerName}` : "No runner selected"}
        className="flex min-w-0 max-w-40 items-center gap-1 truncate rounded px-1.5 py-0.5 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        <Server className="size-3 shrink-0" aria-hidden />
        <span className="truncate">{runnerName ?? "No runner"}</span>
      </button>

      <div className="mx-1 h-4 w-px shrink-0 bg-zinc-200 dark:bg-zinc-800" aria-hidden />

      {session && runBarShowsSession(session, liveRun !== null) && <SessionStatusChip session={session} />}

      {liveRun ? (
        <>
          <RunStatusChip status={liveRun.status} ended={liveEnd} />
          {elapsed && (
            <span className="tabular-nums text-xs text-zinc-500 dark:text-zinc-400">{elapsed}</span>
          )}
        </>
      ) : (
        shownRun && <RunStatusChip status={shownRun.status} />
      )}

      {hasOutput && (
        <Button
          variant={dock.open ? "secondary" : "ghost"}
          size="icon-xs"
          onClick={() => setDockOpen(appPath, !dock.open)}
          title={dock.open ? "Hide output" : "Show output"}
          aria-label={dock.open ? "Hide output" : "Show output"}
        >
          <PanelBottom />
        </Button>
      )}

      <div className="flex shrink-0 items-stretch">
        {liveRun ? (
          <Button
            variant="default"
            size="xs"
            className="rounded-r-none"
            onClick={() => void stopRun(liveRun.id)}
          >
            <Square className="size-2.5 fill-current" aria-hidden />
            Stop
          </Button>
        ) : (
          <TooltipProvider>
            <Tooltip>
              {/* A disabled button takes no pointer events, so the trigger is the span around it. */}
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <Button
                    variant="default"
                    size="xs"
                    className="rounded-r-none"
                    onClick={onRun}
                    disabled={starting || unavailable !== null}
                  >
                    <Play className="size-2.5 fill-current" aria-hidden />
                    Run
                  </Button>
                </span>
              </TooltipTrigger>
              {runNote && <TooltipContent>{runNote}</TooltipContent>}
            </Tooltip>
          </TooltipProvider>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="default"
              size="icon-xs"
              className="rounded-l-none border-l border-l-black/15 dark:border-l-white/15"
              aria-label="Recent runs"
              title="Recent runs"
            >
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel className="flex items-center justify-between gap-2">
              Recent runs
              {hasHistory && (
                <button
                  type="button"
                  onClick={() => clearRunsForApp(appPath)}
                  className="font-normal text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                >
                  Clear
                </button>
              )}
            </DropdownMenuLabel>
            {runs.length === 0 ? (
              <DropdownMenuItem disabled>No runs yet</DropdownMenuItem>
            ) : (
              runs.map((run) => (
                <DropdownMenuItem
                  key={run.id}
                  onSelect={() => selectRun(run.id)}
                  className="justify-between gap-3"
                >
                  <span className="truncate tabular-nums">
                    {new Date(run.startedAt).toLocaleTimeString()}
                  </span>
                  <RunStatusChip status={run.status} ended={programEnd(run)} />
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
