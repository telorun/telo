import { DropdownMenu, Popover } from "radix-ui";
import { useEffect, useId, useRef, useState } from "react";
import type { MenuItem, MenuProps } from "../../../../ui-react/nodejs/src/contract/ui-react-controls.js";
import { stateless, useCloseReason } from "./intents.js";
import { useMarkedContent } from "./layers.js";

/** How long a pointer rests on an entry before its hint is shown. */
const DELAY = 300;

type Opening = "delayed-open" | "instant-open";

/** A list of things to do, opened from the renderer's button: the button is the trigger. */
export function Menu({ size, open, items, onOpenChange, onChange, children }: MenuProps) {
  const { content, ref } = useMarkedContent();
  const closing = useCloseReason(onOpenChange, content);
  return (
    <DropdownMenu.Root open={open} onOpenChange={closing.change}>
      <DropdownMenu.Trigger asChild>{stateless(children)}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          data-telo-part="menu"
          data-size={size}
          ref={ref}
          align="start"
          sideOffset={4}
          onEscapeKeyDown={closing.escape}
          onInteractOutside={closing.outside}
        >
          {items.map((item) => (
            <Entry key={item.key} item={item} onChange={onChange} />
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * One entry, focusable whether or not it is disabled, which says so with
 * `aria-disabled` and reports nothing: it never reaches the primitive as
 * `disabled`, which would take it out of the focus order. Its hint is a
 * tooltip of its own, shown while the entry is highlighted.
 */
function Entry({ item, onChange }: { item: MenuItem; onChange: MenuProps["onChange"] }) {
  const { ref } = useMarkedContent();
  const id = useId();
  const [highlighted, setHighlighted] = useState<Opening | null>(null);
  // Escape closes the hint alone, until the entry is highlighted anew.
  const [silenced, setSilenced] = useState(false);
  const [waited, setWaited] = useState(false);
  const moving = useRef(false);
  const hinting = item.hint !== undefined && highlighted !== null && !silenced;
  const shown = hinting && (highlighted === "instant-open" || waited);
  useEffect(() => {
    setWaited(false);
    if (highlighted !== "delayed-open") return;
    const timer = setTimeout(() => setWaited(true), DELAY);
    return () => clearTimeout(timer);
  }, [highlighted]);
  const highlight = (how: Opening) => {
    setSilenced(false);
    setHighlighted(how);
  };
  return (
    <Popover.Root open={shown}>
      <Popover.Anchor asChild>
        <DropdownMenu.Item
          data-telo-part="menu-item"
          aria-disabled={item.disabled ? true : undefined}
          aria-describedby={shown ? id : undefined}
          onFocus={() => highlight(moving.current ? "delayed-open" : "instant-open")}
          onBlur={() => setHighlighted(null)}
          onPointerMove={() => {
            moving.current = true;
            queueMicrotask(() => (moving.current = false));
          }}
          onPointerDown={(event) => {
            // A press highlights the entry, which is how touch reaches the hint.
            if (document.activeElement !== event.currentTarget) event.currentTarget.focus({ preventScroll: true });
            highlight("instant-open");
          }}
          onSelect={(event) => {
            if (item.disabled) return event.preventDefault();
            onChange(item.key);
          }}
        >
          {item.label}
        </DropdownMenu.Item>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          data-telo-part="tooltip"
          data-state={highlighted ?? "instant-open"}
          ref={ref}
          id={id}
          role="tooltip"
          side="right"
          align="start"
          sideOffset={4}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={() => setSilenced(true)}
        >
          {item.hint}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
