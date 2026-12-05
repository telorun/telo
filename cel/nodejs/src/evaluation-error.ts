/** The failure an evaluation throws: an error value that survived to the top, or a terminal one. */

import type { CelEvaluationCode } from "./cel-value.js";
import type { SourceRange } from "./syntax-tree.js";

/** A failure an evaluation could not carry any further. */
export class CelEvaluationError extends Error {
  readonly code: CelEvaluationCode;
  readonly range?: SourceRange;

  constructor(code: CelEvaluationCode, message: string, range?: SourceRange) {
    super(message);
    this.name = "CelEvaluationError";
    this.code = code;
    if (range) this.range = range;
  }
}
