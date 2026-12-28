import type { RefObject } from "react";
import { useStep } from "./control-size.js";
import { useControl } from "./effective-controls.js";

/** Takes a field's value back. It goes with the value, so the control it stands by takes the focus. */
export function ClearButton({ label, trigger, onClear }: { label: string; trigger: RefObject<HTMLButtonElement | null>; onClear: () => void }) {
  const step = useStep();
  const Icon = useControl("Icon");
  return (
    <button
      data-telo-part="field-clear"
      data-size={step}
      type="button"
      aria-label={label}
      onClick={() => {
        trigger.current?.focus();
        onClear();
      }}
    >
      <Icon name="remove" />
    </button>
  );
}
