import type { ReactNode } from "react";

/** The colour of a series beside its name; empty where it has none. */
export function Swatch({ part, color }: { part?: string; color: string | undefined }): ReactNode {
  return (
    <svg data-telo-part={part} aria-hidden="true" viewBox="0 0 10 10" width={10} height={10}>
      {color !== undefined && <rect width={10} height={10} rx={2} fill={color} />}
    </svg>
  );
}
