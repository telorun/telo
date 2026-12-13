import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Button } from "../ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";

/** The sidebar's bottom button while expanded. */
export function CollapseButton({ onCollapse }: { onCollapse: () => void }) {
  return (
    <Button
      variant="ghost"
      aria-label="Collapse explorer"
      aria-expanded
      onClick={onCollapse}
      className="aria-expanded:bg-transparent aria-expanded:text-zinc-500 hover:bg-muted focus-visible:bg-muted aria-expanded:hover:bg-muted aria-expanded:focus-visible:bg-muted dark:aria-expanded:text-zinc-400 h-8 w-full shrink-0 justify-start gap-2 rounded-none border-t border-zinc-100 px-4 text-xs font-normal text-zinc-500 dark:border-zinc-800 dark:text-zinc-400"
    >
      <PanelLeftClose className="size-4" />
      Collapse
    </Button>
  );
}

/** The sidebar while collapsed: a narrow full-height rail holding the expand button. */
export function CollapsedRail({ onExpand }: { onExpand: () => void }) {
  return (
    <TooltipProvider>
      <div className="flex h-full w-12 flex-none flex-col justify-end border-r border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              aria-label="Expand explorer"
              aria-expanded={false}
              onClick={onExpand}
              className="aria-expanded:bg-transparent aria-expanded:text-zinc-500 hover:bg-muted focus-visible:bg-muted aria-expanded:hover:bg-muted aria-expanded:focus-visible:bg-muted dark:aria-expanded:text-zinc-400 h-auto w-full flex-col gap-0.5 rounded-none py-2 text-[10px] font-normal text-zinc-500 dark:text-zinc-400"
            >
              <PanelLeftOpen className="size-4" />
              Expand
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">Expand explorer</TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}
