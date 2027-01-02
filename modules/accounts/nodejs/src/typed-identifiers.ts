import { normalizeIdentifier } from "@telorun/auth";
import { isValidIdentifier } from "@telorun/identity";
import type { DataValidator } from "@telorun/sdk";
import { refusedInput, type RefusedInput } from "./refused-input.js";

const MAX_CHARACTERS = 256;
/** A username as a schema would write it: not blank, no control or format character, no `@`. */
const USERNAME_PATTERN = "^[^@\\p{Cc}\\p{Cf}]*[^@\\p{Cc}\\p{Cf}\\p{Z}][^@\\p{Cc}\\p{Cf}]*$";

/**
 * Judges the identifiers people type. It is not left to the operations' input
 * contracts, whose findings name no keyword, so a form could not word them.
 */
export class TypedIdentifiers {
  /** `address` is the runtime's own reading of `format: email`. */
  constructor(private readonly address: DataValidator) {}

  /** The finding about a text that is no email address. */
  refuseEmail(pointer: string, text: string): RefusedInput | null {
    if ([...text].length <= MAX_CHARACTERS && this.address.isValid(text)) return null;
    return refusedInput(pointer, "format", { format: "email" }, "is no email address");
  }

  /** The finding about an identifier an administrator typed: an address where it holds `@`, else a username. */
  refuseIdentifier(pointer: string, text: string): RefusedInput | null {
    return normalizeIdentifier(text).includes("@") ? this.refuseEmail(pointer, text) : this.refuseUsername(pointer, text);
  }

  /** The finding about a text nobody may choose as a username. */
  refuseUsername(pointer: string, text: string): RefusedInput | null {
    if ([...text].length > MAX_CHARACTERS) {
      return refusedInput(pointer, "maxLength", { limit: MAX_CHARACTERS }, `has more than ${MAX_CHARACTERS} characters`);
    }
    // Read in normal form, where every spelling of `@` is one.
    if (isValidIdentifier(text) && !normalizeIdentifier(text).includes("@")) return null;
    return refusedInput(pointer, "pattern", { pattern: USERNAME_PATTERN }, "is blank, or holds `@` or a control character");
  }
}
