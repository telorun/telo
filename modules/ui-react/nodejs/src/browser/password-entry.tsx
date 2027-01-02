import { useState } from "react";
import type { PasswordInputProps } from "../contract/ui-react-controls.js";
import { RevealGlyph } from "./controls/reveal-glyph.js";
import { useControl } from "./effective-controls.js";
import { useSay } from "./texts.js";

/** A password box and, over its end, the eye showing what is typed in it. */
export function PasswordEntry(props: Omit<PasswordInputProps, "revealed">) {
  const PasswordInput = useControl("PasswordInput");
  const Tooltip = useControl("Tooltip");
  const say = useSay();
  const [revealed, setRevealed] = useState(false);
  const [named, setNamed] = useState(false);
  const label = say(revealed ? "hidePassword" : "showPassword");
  return (
    <>
      <PasswordInput {...props} revealed={revealed} />
      <Tooltip open={named} label={label} onOpenChange={setNamed}>
        <button
          data-telo-part="field-reveal"
          data-size={props.size}
          type="button"
          aria-label={label}
          aria-controls={props.id}
          disabled={props.disabled}
          // A pointer leaves the caret where it was, so pressing is not leaving the box.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setRevealed(!revealed)}
        >
          <RevealGlyph revealed={revealed} />
        </button>
      </Tooltip>
    </>
  );
}
