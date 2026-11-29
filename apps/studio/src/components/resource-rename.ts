import type { ModuleDocument } from "../model";
import { moduleParseError, parseModuleDocument } from "../yaml-document";

/** A rename the engine planned: every document it touches, as its text after. */
export interface PlannedRename {
  files: Array<{ filePath: string; text: string }>;
  /** Writes it into the open models; answers why it could not. */
  apply(): string | null;
  /** Puts the models back as they were before `apply`. */
  revert(): void;
}

export interface SourceEdit {
  filePath: string;
  moduleDoc: ModuleDocument;
}

/**
 * Lands a planned rename in the open models and the workspace together, or in
 * neither: everything that can refuse is asked before the models change, and a
 * commit that fails puts them back. Answers the reason for a refusal, null once
 * it landed.
 */
export async function landRename(
  plan: PlannedRename,
  host: {
    /** Why nothing may be written now; null when it may. */
    paused(): string | null;
    /** The module a file belongs to. */
    ownerOf(filePath: string): string | undefined | null;
    /** Commits every edit or none; answers why it could not. */
    commit(edits: SourceEdit[]): Promise<string | null>;
  },
): Promise<string | null> {
  const edits: SourceEdit[] = [];
  for (const file of plan.files) {
    const moduleDoc = parseModuleDocument(file.filePath, file.text);
    const parseError = moduleParseError(moduleDoc);
    if (parseError) return `The rename would leave ${file.filePath} unreadable: ${parseError}`;
    if (!host.ownerOf(file.filePath)) return `${file.filePath} belongs to no module of this workspace, so the rename cannot be written to it.`;
    edits.push({ filePath: file.filePath, moduleDoc });
  }
  const paused = host.paused();
  if (paused) return paused;
  const refusal = plan.apply();
  if (refusal) return refusal;
  try {
    const failure = await host.commit(edits);
    if (failure) plan.revert();
    return failure;
  } catch (error) {
    plan.revert();
    throw error;
  }
}
