import {
  describeAcceptance,
  describeAutoMark,
  describeEngineVersion,
  describeTeloStatus,
  describeVersionMark,
  type VersionMarks,
} from "@telorun/language-host";
import { STUDIO_TELO_STATUS_HOST } from "../language/telo-status-host";
import { versionMenuRows } from "../language/version-menu";
import { AlertTriangle, CircleCheck, CircleX, Loader2, RotateCw } from "lucide-react";
import { useState } from "react";
import type { TeloLanguage } from "../hooks/useLanguageSession";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";


/**
 * "Telo X" for the active module, the workspace's telo version setting, and
 * the error states — offline and uncached, a pin this editor does not offer,
 * an engine refused by verification, nothing satisfying the module's ranges —
 * each with "Select version" and "Retry".
 */
export function TeloVersionControl({ language }: { language: TeloLanguage }) {
  const [open, setOpen] = useState(false);
  const [marks, setMarks] = useState<VersionMarks | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (language.kind === "failed") {
    return (
      <span className="flex items-center gap-1 text-xs text-red-600 dark:text-red-400" data-tooltip={language.failure}>
        <AlertTriangle className="size-3.5" />
        Telo unavailable
      </span>
    );
  }

  const { status, teloVersion } = language;
  const { detail } = describeTeloStatus(status, STUDIO_TELO_STATUS_HOST);
  // Beside the menu, which already names the choice: the version in effect, and
  // only whether Auto chose it. Everything else about it is the tooltip's.
  const label =
    (status.version === undefined ? "Telo" : `Telo ${status.version.split("+")[0]}`) +
    (teloVersion === "auto" ? " (auto)" : "");
  const run = (action: Promise<unknown>) => {
    setActionError(null);
    action.catch((error: unknown) => setActionError(error instanceof Error ? error.message : String(error)));
  };
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) run(language.markVersions().then(setMarks));
  };
  const listed = marks?.versions ?? [];
  const auto = describeAutoMark(marks ?? { versions: [] });
  const current = teloVersion !== "auto" && !listed.some((v) => v.version === teloVersion) ? [teloVersion] : [];

  return (
    <TooltipProvider>
      <div className="flex items-center gap-1.5 text-xs">
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              className={
                status.error
                  ? "flex cursor-default items-center gap-1 text-red-600 dark:text-red-400"
                  : "cursor-default text-zinc-600 dark:text-zinc-300"
              }
              aria-label={detail}
            >
              {status.error && <AlertTriangle className="size-3.5" />}
              {!status.error && status.starting && <Loader2 className="size-3.5 animate-spin" />}
              {label}
            </span>
          </TooltipTrigger>
          <TooltipContent>{actionError ?? detail}</TooltipContent>
        </Tooltip>
        <Select
          value={teloVersion}
          open={open}
          onOpenChange={onOpenChange}
          onValueChange={(value) => run(language.setTeloVersion(value))}
        >
          <SelectTrigger size="sm" className="h-7 text-xs" aria-label="Telo version to edit against">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto" description={auto.detail || undefined}>
              {auto.label}
            </SelectItem>
            {current.map((version) => (
              <SelectItem key={version} value={version} description={marks ? "not offered" : undefined}>
                {describeEngineVersion(version)}
              </SelectItem>
            ))}
            {versionMenuRows(listed, teloVersion === "auto" ? undefined : teloVersion).map((row) => {
              const mark = describeVersionMark(row.mark, { acceptance: false });
              const acceptance = describeAcceptance(row.mark);
              return (
                <SelectItem
                  key={row.mark.version}
                  value={row.mark.version}
                  description={mark.detail || undefined}
                  icon={
                    acceptance === undefined ? undefined : row.mark.accepted ? (
                      <CircleCheck
                        role="img"
                        aria-label={acceptance}
                        className="size-3.5 text-green-600 dark:text-green-400"
                      />
                    ) : (
                      <CircleX
                        role="img"
                        aria-label={acceptance}
                        className="size-3.5 text-red-600 dark:text-red-400"
                      />
                    )
                  }
                  className={row.nested ? "pl-6" : undefined}
                >
                  {mark.label}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        {status.error && (
          <>
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => onOpenChange(true)}>
              Select version
            </Button>
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => run(language.retry())}>
              <RotateCw className="size-3.5" />
              Retry
            </Button>
          </>
        )}
      </div>
    </TooltipProvider>
  );
}
