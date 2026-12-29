import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStep } from "../control-size.js";
import { useControl } from "../effective-controls.js";
import { useSay } from "../texts.js";

/** Of the ring around the datum read. */
export const RADIUS = 5;

/** What pressing a datum can do: write its selection, or leave it out where it is selected; open what it leads to, given the element standing at it. */
export interface PressActions {
  select?: { selected: boolean; run(): void };
  open?: { run(at: HTMLElement): void };
}

/** The datum pressed last: where it stands, what it is called, and what it can do. */
export interface Pressed extends PressActions {
  x: number;
  y: number;
  name: string;
}

/**
 * What stands at the datum pressed last: what a menu, or a page opened there,
 * is placed against and gives the focus back to, which it hands on to the
 * picture. `asked` for a menu, it asks what a press that could both select and
 * open is to do, and a choice runs once the menu has closed; asked to open, it
 * opens at once.
 */
export function PressPoint({ pressed, asked, onDone, onReturn }: { pressed: Pressed | null; asked: "menu" | "open" | null; onDone(): void; onReturn(): void }): ReactNode {
  const Menu = useControl("Menu");
  const say = useSay();
  const step = useStep();
  const point = useRef<HTMLButtonElement | null>(null);
  const [chosen, setChosen] = useState<string>();
  const asking = asked === "menu" && pressed !== null;
  useEffect(() => {
    if (asked !== "open") return;
    onDone();
    pressed?.open?.run(point.current!);
  }, [asked]);
  useEffect(() => {
    if (asking || chosen === undefined) return;
    setChosen(undefined);
    if (chosen === "press-open") pressed?.open?.run(point.current!);
    else pressed?.select?.run();
  }, [asking, chosen]);
  return (
    <Menu
      size={step}
      open={asking}
      items={[
        { key: "press-select", label: say(pressed?.select?.selected ? "chartClearSelection" : "chartPressSelect") },
        { key: "press-open", label: say("chartPressOpen") },
      ]}
      onOpenChange={(open) => !open && onDone()}
      onChange={setChosen}
    >
      <button type="button" tabIndex={-1} ref={point} aria-label={pressed?.name} aria-hidden={asking ? undefined : true} style={{ left: (pressed?.x ?? 0) - RADIUS, top: (pressed?.y ?? 0) - RADIUS, width: RADIUS * 2, height: RADIUS * 2 }} onFocus={onReturn} />
    </Menu>
  );
}
