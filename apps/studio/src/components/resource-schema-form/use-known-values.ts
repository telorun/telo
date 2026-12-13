import { concretePathOf } from "@telorun/sdk";
import { useEffect, useState } from "react";
import type { KnownValueItem } from "@telorun/editor-protocol";
import { useCelFieldSource } from "../../language/cel-field-context";
import type { CelFieldTarget } from "./types";

/** JSON-RPC "method not found": an engine older than `telo/knownValues`. */
const METHOD_NOT_FOUND = -32601;

/**
 * The values the module's engine lists for the field at `target`, or none where
 * there is no engine to ask, the field has none, or the engine predates the
 * request. Any other failure is returned as `error`.
 */
export function useKnownValues(target: (CelFieldTarget & { path: (string | number)[] }) | undefined): {
  values: KnownValueItem[];
  error?: string;
} {
  const source = useCelFieldSource();
  const [answer, setAnswer] = useState<{ values: KnownValueItem[]; error?: string }>({ values: [] });
  const kind = target?.resource.kind;
  const name = target?.resource.name;
  const path = target?.path;
  // An array has no identity across renders: the effect keys on its content.
  const pathKey = path ? JSON.stringify(path) : undefined;
  const session = source?.session;
  const modulePath = source?.modulePath;

  useEffect(() => {
    if (!session?.knownValues || !modulePath || !kind || !name || !path) {
      setAnswer({ values: [] });
      return;
    }
    let current = true;
    session
      .knownValues({ modulePath, resource: { kind, name }, path: concretePathOf(path) })
      .then((values) => current && setAnswer({ values }))
      .catch((error: unknown) => {
        if (!current) return;
        const code = (error as { code?: number } | null)?.code;
        setAnswer(
          code === METHOD_NOT_FOUND
            ? { values: [] }
            : { values: [], error: error instanceof Error ? error.message : String(error) },
        );
      });
    return () => {
      current = false;
    };
  }, [session, modulePath, kind, name, pathKey]);

  return answer;
}
