import type { ShapeProblem } from "./schema-scope";

/** Stands where a field's control would, when the schema giving it its shape
 *  could not be read. No control is offered: one of a guessed type would write a
 *  value the field may not take. */
export function UnresolvedShapeField({ problem }: { problem: ShapeProblem }) {
  return (
    <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
      This field&apos;s shape comes from <code>{problem.source}</code>
      {problem.state === "unset" ? (
        <>
          : choose <code>{problem.field}</code> first
        </>
      ) : (
        ", which could not be loaded"
      )}
      .
    </p>
  );
}
