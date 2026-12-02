import { Tooltip as TooltipPrimitive } from "radix-ui";
import { cloneElement, useId } from "react";
import type { TooltipProps } from "../../../../ui-react/nodejs/src/contract/ui-react-controls.js";
import { useCloseReason } from "./intents.js";
import { useMarkedContent } from "./layers.js";

/** The name of the renderer's element, shown on hover and on focus. */
export function Tooltip({ open, label, onOpenChange, children }: TooltipProps) {
  const { content, ref } = useMarkedContent();
  const closing = useCloseReason(onOpenChange, content);
  const id = useId();
  // The primitive names its own hidden copy of the label; the button is described by the part,
  // and keeps a state of its own (a preset is on or off) where it has one.
  const trigger = cloneElement(children, {
    "data-state": (children.props as { "data-state"?: string })["data-state"],
    "aria-describedby": open ? id : (children.props as { "aria-describedby"?: string })["aria-describedby"],
  } as Record<string, unknown>);
  return (
    <TooltipPrimitive.Provider delayDuration={300}>
      <TooltipPrimitive.Root open={open} onOpenChange={closing.change}>
        <TooltipPrimitive.Trigger asChild>{trigger}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            data-telo-part="tooltip"
            id={id}
            role="tooltip"
            ref={ref}
            sideOffset={6}
            onEscapeKeyDown={closing.escape}
            onPointerDownOutside={closing.outside}
          >
            <span aria-hidden="true">{label}</span>
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
