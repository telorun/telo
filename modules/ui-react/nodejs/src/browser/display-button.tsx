import { cloneElement, useContext, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import type { IconName, Size } from "../contract/ui-react-controls.js";
import { useControl } from "./effective-controls.js";
import { Reasoned } from "./reasoned.js";
import { assetUrl, RendererContext } from "./renderer-context.js";

/** How one button is drawn, as a `ButtonDisplay` crosses the wire. */
export type ButtonSpec = { type: "text"; size: Size } | { type: "icon"; icon: { digest: string; name: string } | null; label: "shown" | "hidden"; size: Size };

interface DisplayedProps {
  display: ButtonSpec;
  /** The button's text: its content, or its accessible name and tooltip when drawn as a glyph alone. */
  text: string;
  /** The look's glyph for what the button does, drawn when the display names no file of its own. */
  glyph: IconName;
  /** Where the button's availability can fail: why it is unavailable now, `null` while it is not, absent where it never is. Shown as the button's tooltip. */
  reason?: string | null;
  /** The element drawn, given what goes inside it: an `a` or a `button` with its own attributes. */
  children: ReactElement<{ children?: ReactNode; "aria-label"?: string; "data-size"?: string }>;
}

/**
 * A button of any element drawn as its display says: its text, a glyph beside
 * its text, or a glyph alone named to assistive technology and shown as a
 * tooltip. A glyph of the look's own is an `Icon`; a file of the page's is a
 * `glyph` part the look never mirrors.
 */
export function Displayed({ display, text, glyph, reason, children }: DisplayedProps) {
  const environment = useContext(RendererContext);
  const Icon = useControl("Icon");
  const Tooltip = useControl("Tooltip");
  const [named, setNamed] = useState(false);
  if (display.type === "text") {
    const drawn = cloneElement(children, { "data-size": display.size, children: text });
    return reason === undefined ? drawn : <Reasoned reason={reason}>{drawn}</Reasoned>;
  }
  const drawn = display.icon ? (
    <span data-telo-part="glyph" aria-hidden="true" style={{ "--ui-react-glyph": `url(${JSON.stringify(assetUrl(environment, display.icon))})` } as CSSProperties} />
  ) : (
    <Icon name={glyph} />
  );
  if (display.label === "shown") {
    const shown = cloneElement(children, { "data-size": display.size }, drawn, text);
    return reason === undefined ? shown : <Reasoned reason={reason}>{shown}</Reasoned>;
  }
  // A glyph alone says what it does; while it is unavailable, says why instead.
  return (
    <Tooltip open={named} label={reason ?? text} onOpenChange={setNamed}>
      {cloneElement(children, { "aria-label": text, "data-size": display.size, children: drawn })}
    </Tooltip>
  );
}
