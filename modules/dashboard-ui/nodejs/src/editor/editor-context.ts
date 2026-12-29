import { createContext, useContext } from "react";
import type { DashboardDocument, Path } from "./dashboard-document.js";
import type { Issue } from "./dashboard-requests.js";
import type { Palette } from "./editor-palette.js";

/** One change of the document. Typing in one field is one step to undo, by its `typing` place; `takes` is the key of the words typed that it puts into the document. */
export type Edit = (change: (document: DashboardDocument) => DashboardDocument, options?: { typing?: string; select?: Path | null; say?: string; takes?: string }) => void;

export type Say = (key: string, values?: Readonly<Record<string, string | number>>) => string;

/** Words typed in a field that are not in the document, by the key of its place: YAML is taken once its field is left. */
export interface Unread {
  readonly text: string;
  /** What the field is called. */
  readonly label: string;
  /** Why they could not be read, once that was tried. */
  readonly reason?: string;
}

export interface Editing {
  readonly document: DashboardDocument;
  readonly palette: Palette;
  readonly issues: readonly Issue[];
  /** The same by the panel each is of, as `byPanel` answers them. */
  readonly panelIssues: ReadonlyMap<string, readonly Issue[]>;
  readonly edit: Edit;
  readonly unread: ReadonlyMap<string, Unread>;
  /** Keeps the words of a field, or lets go of them. */
  readonly keep: (key: string, unread: Unread | undefined) => void;
  readonly say: Say;
}

export const EditingContext = createContext<Editing | undefined>(undefined);
export const useEditing = (): Editing => useContext(EditingContext)!;

/** A text of the editor with its placeholders filled. */
export const sayer = (texts: Readonly<Record<string, string>>): Say => (key, values = {}) => (texts[key] ?? key).replace(/\{\$(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
