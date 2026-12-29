import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useEditing } from "./editor-context.js";

export interface RowButton {
  readonly label: string;
  readonly disabled?: boolean;
  readonly press: () => void;
}

/** Buttons on one row; those it has no room for stand in a menu at its end. */
export function ButtonRow({ buttons }: { buttons: readonly RowButton[] }): ReactNode {
  const { say } = useEditing();
  const row = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const [fitting, setFitting] = useState(buttons.length);
  const labels = buttons.map(({ label }) => label).join("\n");
  useLayoutEffect(() => {
    const shown = row.current!;
    // What does not fit wraps below the one line that is seen; a first one wider than the line does not fit either.
    const measure = () => {
      const [first, ...rest] = [...shown.children] as HTMLElement[];
      setFitting(first!.offsetWidth > shown.clientWidth ? 0 : 1 + rest.filter((button) => button.offsetTop === first!.offsetTop).length);
    };
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(shown);
    return () => watching.disconnect();
  }, [labels]);
  const close = () => {
    menu.current!.open = false;
  };
  const button = ({ label, disabled, press }: RowButton, hidden = false) => (
    <button
      key={label}
      type="button"
      disabled={disabled}
      data-hidden={hidden || undefined}
      onClick={() => {
        if (menu.current) close();
        press();
      }}
    >
      {label}
    </button>
  );
  return (
    <span className="telo-dashboard-row" onClick={(event) => event.stopPropagation()}>
      <span ref={row} className="telo-dashboard-row-shown">
        {buttons.map((each, index) => button(each, index >= fitting))}
      </span>
      {fitting < buttons.length && (
        <details
          ref={menu}
          className="telo-dashboard-row-menu"
          onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && close()}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !menu.current!.open) return;
            event.stopPropagation();
            close();
            menu.current!.querySelector("summary")!.focus();
          }}
        >
          <summary>{say("more")}</summary>
          <span>{buttons.slice(fitting).map((each) => button(each))}</span>
        </details>
      )}
    </span>
  );
}
