/** The Node checker for the `xslt-pattern` Telo format: an XSLT pattern in the
 *  streamable profile, read by `xpath-reading.ts`. Browser-safe. */

import type { TeloFormatChecker } from "./telo-format.js";
import { readXsltPattern } from "./xpath-reading.js";

export const xsltPatternChecker: TeloFormatChecker = {
  check(value) {
    const reading = readXsltPattern(value);
    return "invalid" in reading ? { reason: reading.invalid, offset: reading.offset } : undefined;
  },
};
