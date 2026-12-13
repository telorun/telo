import { concretePathToPointer } from "../../../../lib/concrete-path";

/**
 * Concrete field path → JSON Pointer.
 *
 * The projection speaks concrete paths (`steps[0].then[1]`, `tokens["font.body"]`)
 * because that is what a manifest walk and a position index are keyed by; the
 * editor's AST operations take pointers (`/steps/0/then/1`). One conversion, at
 * the boundary between them — a second spelling of this rule is how a canvas
 * edit lands on the wrong node, silently, since both forms are plausible
 * strings.
 */
export function jsonPointer(path: string): string {
  return concretePathToPointer(path);
}
