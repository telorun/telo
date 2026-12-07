import type { DeploymentError } from "@telorun/deploy-protocol";

/** One diagnostic of a source's build, with the workspace file it is at when the host said where. */
export interface LocatedDiagnostic {
  severity: string | null;
  code: string | null;
  message: string;
  /** Workspace-relative, `/`-separated; null when the host named no place. */
  file: string | null;
  /** 1-based. */
  line: number | null;
  /** 1-based. */
  column: number | null;
}

/**
 * The diagnostics of a deployment that failed to prepare. A source version's tree is the workspace, so the
 * `file` the host reports is the workspace's own path. A failure with no diagnostics is its own message.
 */
export function locateDiagnostics(error: DeploymentError | null): LocatedDiagnostic[] {
  if (error === null) return [];
  const items = error.diagnostics ?? [];
  if (items.length === 0) return [{ severity: "error", code: error.code, message: error.message, file: null, line: null, column: null }];
  return items.map((item) => {
    const placed = item.file !== undefined && item.line !== undefined && item.column !== undefined;
    return {
      severity: item.severity ?? null,
      code: item.code ?? null,
      message: item.message,
      file: placed ? item.file! : null,
      line: placed ? item.line! : null,
      column: placed ? item.column! : null,
    };
  });
}

export function locatedWords(diagnostic: LocatedDiagnostic): string {
  const place = diagnostic.file === null ? "" : `${diagnostic.file}:${diagnostic.line}:${diagnostic.column}  `;
  return `${place}${diagnostic.message}${diagnostic.code ? ` (${diagnostic.code})` : ""}`;
}
