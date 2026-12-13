import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

/** A field's description, behind an icon beside its label: it opens on click,
 *  tap or Enter, so it works where a hover tooltip does not. */
export function FieldHelp({ text, label }: { text: string; label?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label ? `About ${label}` : "About this field"}
          data-tooltip="Description"
          className="inline-flex shrink-0 items-center rounded text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-300"
        >
          <Info className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="block w-80 whitespace-pre-line text-xs font-normal text-zinc-700 dark:text-zinc-200"
      >
        {text}
      </PopoverContent>
    </Popover>
  );
}
