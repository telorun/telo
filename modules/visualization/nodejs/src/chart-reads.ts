/** What a declared chart reads of a root its holder binds, so that a holder hands over nothing else. */

import { parseExpression, rootMemberReads } from "@telorun/cel";

/** Values and not expressions: a drawing function's settings, and a map's outlines. */
const GIVEN: ReadonlySet<string> = new Set(["props", "shapes"]);

/** The members of `root` that the expressions in `parts` read; null where one reads the root as a whole. */
export function membersRead(parts: unknown, root: string): ReadonlySet<string> | null {
  const members = new Set<string>();
  const whole = (part: unknown): boolean => {
    if (Array.isArray(part)) return part.some(whole);
    if (typeof part !== "object" || part === null) return false;
    const { expression } = part as { expression?: unknown };
    if (typeof expression !== "string") return Object.entries(part).some(([key, member]) => !GIVEN.has(key) && whole(member));
    return rootMemberReads(parseExpression(expression).root, root).some((read) => {
      const [first] = read.steps;
      if (read.whole || typeof first?.key !== "string") return true;
      members.add(first.key);
      return false;
    });
  };
  return whole(parts) ? null : members;
}
