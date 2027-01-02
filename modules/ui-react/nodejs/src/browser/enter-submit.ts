import { useEffect, useRef, useState, type KeyboardEvent } from "react";

/**
 * Enter in a box of a form submits it, and the renderer decides so: an Enter
 * press during which a box's control reports `onCommit`. A control using Enter
 * for something else reports none, so nothing is submitted.
 *
 * `submit` runs once what that press reported has been drawn, so it reads the
 * value just typed. `onKeyDownCapture` goes on the form, above every control,
 * and `committed` on the form's `onCommit`.
 */
export function useEnterSubmit(submit: () => void) {
  const press = useRef<globalThis.KeyboardEvent>(undefined);
  const [presses, setPresses] = useState(0);
  const latest = useRef(submit);
  latest.current = submit;
  useEffect(() => {
    if (presses > 0) latest.current();
  }, [presses]);
  return {
    onKeyDownCapture(event: KeyboardEvent) {
      press.current = event.key === "Enter" ? event.nativeEvent : undefined;
    },
    /** `from`: a commit that is no box's, as a slider let go of or the focus leaving a whole field. */
    committed(from?: "elsewhere") {
      const pressed = press.current;
      // A commit outside the press, as on leaving the box, finds its dispatch over.
      if (from === "elsewhere" || pressed === undefined || pressed.eventPhase === Event.NONE) return;
      press.current = undefined;
      // The browser's own submission of a form is never added to this one.
      pressed.preventDefault();
      // Held down, or ending a composition (229 where a browser tells it no other way).
      if (pressed.repeat || pressed.isComposing || pressed.keyCode === 229) return;
      setPresses((count) => count + 1);
    },
  };
}
