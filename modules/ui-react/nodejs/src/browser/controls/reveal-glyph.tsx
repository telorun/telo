import { Eye, EyeOff } from "lucide-react";

/**
 * The eye over a password box: open to show what is typed, struck out to hide it. Not an `IconName`:
 * a control set published for this generation draws its own `Icon` and would not know the name.
 */
export function RevealGlyph({ revealed }: { revealed: boolean }) {
  const Glyph = revealed ? EyeOff : Eye;
  return <Glyph aria-hidden="true" focusable="false" />;
}
