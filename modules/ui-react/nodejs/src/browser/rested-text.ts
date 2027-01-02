import { useCallback, useEffect, useState } from "react";
import { TYPING_PAUSE } from "./typing-pause.js";

/** What is typed once it has rested for the typing pause, an emptied box at once; and what ends the pause now. */
export function useRested(text: string): [rested: string, send: () => void] {
  const [rested, setRested] = useState(text);
  useEffect(() => {
    if (text === "") return setRested("");
    const pause = setTimeout(() => setRested(text), TYPING_PAUSE);
    return () => clearTimeout(pause);
  }, [text]);
  const send = useCallback(() => setRested(text), [text]);
  return [rested, send];
}
