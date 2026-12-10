import { useState } from "react";
import type { KnownValueItem } from "@telorun/editor-protocol";
import { Command, CommandItem, CommandList } from "../ui/command";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/popover";
import { useControlAttributes } from "./field-naming";

interface KnownValueInputProps {
  values: KnownValueItem[];
  value: string;
  onValueChange: (next: string) => void;
  onBlur: () => void;
  disabled: boolean;
  className: string;
}

/**
 * A text field with the engine's known values offered beneath it. The set is
 * open — a computed value is legal — so the text stays free and a pick only
 * fills it in. The input keeps focus; the list is a cmdk `Command` whose
 * keyboard events the input forwards, so arrows and Enter pick.
 */
export function KnownValueInput({
  values,
  value,
  onValueChange,
  onBlur,
  disabled,
  className,
}: KnownValueInputProps) {
  const naming = useControlAttributes();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState("");
  const listId = `${naming.id ?? "known-values"}-list`;
  const shown = values.filter((known) => known.value.toLowerCase().includes(value.toLowerCase()));
  const expanded = open && shown.length > 0;
  const activeIndex = shown.findIndex((known) => known.value === active);

  const move = (step: number) => {
    const from = activeIndex < 0 ? (step > 0 ? -1 : 0) : activeIndex;
    setActive(shown[(from + step + shown.length) % shown.length].value);
  };

  return (
    <Popover open={expanded} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <input
          {...naming}
          type="text"
          role="combobox"
          aria-expanded={expanded}
          aria-autocomplete="list"
          aria-controls={expanded ? listId : undefined}
          aria-activedescendant={expanded && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          autoComplete="off"
          value={value}
          onChange={(e) => {
            onValueChange(e.target.value);
            setActive("");
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setOpen(false);
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              if (!expanded) return setOpen(true);
              e.preventDefault();
              move(e.key === "ArrowDown" ? 1 : -1);
            } else if (e.key === "Enter" && expanded && activeIndex >= 0) {
              e.preventDefault();
              onValueChange(active);
              setOpen(false);
            }
          }}
          onBlur={onBlur}
          disabled={disabled}
          className={className}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) gap-0 p-1"
        // The input keeps focus: typing goes on while the list is open.
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if ((e.target as HTMLElement | null)?.getAttribute("role") === "combobox") e.preventDefault();
        }}
      >
        <Command shouldFilter={false} value={active} onValueChange={setActive} className="bg-transparent">
          <CommandList id={listId}>
            {shown.map((known, index) => (
              <CommandItem
                key={known.value}
                id={`${listId}-${index}`}
                value={known.value}
                // Before the input's blur, which would close the list first.
                onMouseDown={(e) => e.preventDefault()}
                onSelect={() => {
                  onValueChange(known.value);
                  setOpen(false);
                }}
              >
                <span className="font-mono text-xs">{known.value}</span>
                {known.description && (
                  <span className="text-xs text-muted-foreground">{known.description}</span>
                )}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
