/** The Node checker for the `xpath` Telo format: an XPath 1.0 expression with
 *  the core function library and no variables, read by `xpath-reading.ts`.
 *  Browser-safe. */

import type { TeloFormatChecker } from "./telo-format.js";
import { readXPath } from "./xpath-reading.js";

export const xpathChecker: TeloFormatChecker = {
  check(value) {
    const reading = readXPath(value);
    return "invalid" in reading ? { reason: reading.invalid, offset: reading.offset } : undefined;
  },
};
