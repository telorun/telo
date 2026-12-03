import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { MenuProps } from "../../contract/ui-react-controls.js";
import { FloatingList, opensList } from "./floating-list.js";
import { LAYER, useLayer } from "./layers.js";
import { usePlacement } from "./placement.js";
import { asTrigger } from "./shared.js";
import { DELAY } from "./tooltip.js";

type Opening = "delayed-open" | "instant-open";

/** The entry with the focus, and whether it took it from a moving pointer. */
interface Highlight {
  index: number;
  element: HTMLElement;
  how: Opening;
}

/** A list of things to do, opened from the renderer's button: the button is the trigger. */
export function Menu({ size, open, items, onOpenChange, onChange, children }: MenuProps) {
  const listId = useId();
  const hintId = useId();
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  // The entry whose hint Escape closed: it stays closed until an entry is highlighted anew.
  const [silenced, setSilenced] = useState<number | null>(null);
  const moving = useRef(false);
  useEffect(() => {
    if (!open) setHighlight(null);
  }, [open]);
  useEffect(() => {
    if (highlight === null || highlight.index !== silenced) setSilenced(null);
  }, [highlight?.index]);
  const choose = (index: number) => {
    if (items[index].disabled) return;
    onChange(items[index].key);
    onOpenChange(false, "close");
  };
  const hinted = highlight && highlight.index !== silenced ? highlight : null;
  const hint = hinted ? items[hinted.index]?.hint : undefined;
  // The entry whose hint is drawn: at once for a key or a press, after a pause for a moving pointer.
  const [shown, setShown] = useState<number | null>(null);
  const hinting = hinted !== null && hint !== undefined;
  useEffect(() => {
    if (!hinting) return setShown(null);
    if (hinted.how === "instant-open") return setShown(hinted.index);
    setShown(null);
    const timer = setTimeout(() => setShown(hinted.index), DELAY);
    return () => clearTimeout(timer);
  }, [hinting, hinted?.index, hinted?.how]);
  return (
    <>
      {asTrigger(children, setTrigger, {
        "aria-haspopup": "menu",
        "aria-expanded": open,
        "aria-controls": open ? listId : undefined,
        onClick: () => (open ? onOpenChange(false, "close") : onOpenChange(true)),
        onKeyDown: (event: KeyboardEvent) => {
          if (open || !opensList(event)) return;
          event.preventDefault();
          onOpenChange(true);
        },
      })}
      {open && (
        <FloatingList part="menu" size={size} id={listId} trigger={trigger} role="menu" entryRole="menuitem" onOpenChange={onOpenChange} onEntryKey={choose}>
          {(entryProps) =>
            items.map((item, index) => {
              const own = entryProps(index);
              return (
                <div
                  key={item.key}
                  {...own}
                  data-telo-part="menu-item"
                  role="menuitem"
                  aria-disabled={item.disabled ? true : undefined}
                  aria-describedby={shown === index ? hintId : undefined}
                  onFocus={(event) => {
                    own.onFocus();
                    setHighlight({ index, element: event.currentTarget, how: moving.current ? "delayed-open" : "instant-open" });
                  }}
                  onBlur={() => {
                    own.onBlur();
                    setHighlight((held) => (held?.index === index ? null : held));
                  }}
                  onPointerMove={(event) => {
                    moving.current = true;
                    own.onPointerMove(event);
                    moving.current = false;
                  }}
                  onPointerDown={(event) => {
                    // A press highlights the entry, which is how touch reaches the hint.
                    const element = event.currentTarget;
                    if (document.activeElement !== element) element.focus({ preventScroll: true });
                    setHighlight({ index, element, how: "instant-open" });
                  }}
                  onClick={() => choose(index)}
                >
                  {item.label}
                </div>
              );
            })
          }
        </FloatingList>
      )}
      {open && hinted && hint !== undefined && shown === hinted.index && (
        <MenuHint id={hintId} text={hint} highlight={hinted} onEscape={() => setSilenced(hinted.index)} />
      )}
    </>
  );
}

/** An entry's hint, beside the entry while it is highlighted. */
function MenuHint({ id, text, highlight, onEscape }: { id: string; text: string; highlight: Highlight; onEscape: () => void }) {
  const content = useRef<HTMLDivElement | null>(null);
  const { setFloating, style } = usePlacement(highlight.element, "end", "start", 4);
  useLayer(true, {
    roots: () => [content.current],
    inside: () => [content.current, highlight.element],
    modal: false,
    stopsBeneath: false,
    onEscape,
    returnsFocus: false,
  });
  return createPortal(
    <div
      data-telo-part="tooltip"
      {...{ [LAYER]: "" }}
      data-state={highlight.how}
      role="tooltip"
      id={id}
      ref={(node) => {
        content.current = node;
        setFloating(node);
      }}
      style={style}
    >
      {text}
    </div>,
    document.body,
  );
}
