import { useContext, type ReactNode } from "react";
import type { MessageValue } from "@telorun/message-format";
import { RootsContext } from "./renderer-context.js";
import type { Roots } from "./scope.js";
import { formatTextOutcome, TextsContext, UNAVAILABLE, useSay, type WireText } from "./texts.js";

/** What stands where a delegated value failed to evaluate: an inline, quiet marker. */
export function ValueError(): ReactNode {
  const say = useSay();
  return <span data-telo-part="value-error">{say("valueUnavailable")}</span>;
}

/** What draws a wire text where a node can show more than text: a text with a failing value is the `value-error` part. */
export function useTextNode(): (text: WireText, values?: Readonly<Record<string, MessageValue>>, roots?: Roots) => ReactNode {
  const texts = useContext(TextsContext);
  const scope = useContext(RootsContext);
  return (text, values, roots) => {
    const formatted = formatTextOutcome(texts, text, roots ?? scope, values);
    return formatted === UNAVAILABLE ? <ValueError /> : formatted;
  };
}
