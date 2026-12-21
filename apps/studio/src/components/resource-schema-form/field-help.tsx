import { Info } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

/** Long enough to carry the pointer from the icon onto the popover. */
const CLOSE_AFTER_MS = 150;

/** A field's description, behind an icon beside its label: it opens on hover, and
 *  on click, tap or Enter where there is nothing to hover with. */
export function FieldHelp({ text, label }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false);
  // Opened by the pointer: it takes no focus and leaving closes it. A click keeps it.
  const hovered = useRef(false);
  const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stay = () => clearTimeout(closing.current);
  useEffect(() => stay, []);

  const enter = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    stay();
    if (open) return;
    hovered.current = true;
    setOpen(true);
  };
  const leave = () => {
    if (hovered.current) closing.current = setTimeout(() => setOpen(false), CLOSE_AFTER_MS);
  };
  const keepOnFocus = (event: Event) => {
    if (hovered.current) event.preventDefault();
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        stay();
        if (next) hovered.current = false;
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label ? `About ${label}` : "About this field"}
          className="inline-flex shrink-0 items-center rounded text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-300"
          onPointerEnter={enter}
          onPointerLeave={leave}
          onClick={(event) => {
            // Already shown by the hover: the click pins it rather than closing it.
            if (!open || !hovered.current) return;
            event.preventDefault();
            stay();
            hovered.current = false;
          }}
        >
          <Info className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        collisionPadding={8}
        className="block w-fit max-w-80 whitespace-pre-line text-xs font-normal text-zinc-700 dark:text-zinc-200"
        onPointerEnter={stay}
        onPointerLeave={leave}
        onOpenAutoFocus={keepOnFocus}
        onCloseAutoFocus={keepOnFocus}
      >
        {text}
      </PopoverContent>
    </Popover>
  );
}
