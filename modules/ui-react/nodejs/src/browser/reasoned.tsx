import { useState, type ReactElement } from "react";
import { useControl } from "./effective-controls.js";

/**
 * A control whose enablement can fail, drawn with the reason in a tooltip: the
 * `Tooltip` control opens on hover and on focus while `reason` is given and
 * links it to the control by `aria-describedby`. The element stays the same
 * element whether or not a reason is given, so a control that becomes
 * available keeps its focus. A control that cannot be used carries
 * {@link unavailable}; nothing is drawn beside it.
 */
export function Reasoned({ reason, children }: { reason: string | null; children: ReactElement }) {
  const Tooltip = useControl("Tooltip");
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={reason !== null && open} label={reason ?? ""} onOpenChange={(next) => setOpen(next && reason !== null)}>
      {children}
    </Tooltip>
  );
}

/** What a control that cannot be used now carries: still focusable, said to be unavailable. */
export const unavailable = (reason: string | null): { "aria-disabled": true | undefined } => ({ "aria-disabled": reason === null ? undefined : true });
