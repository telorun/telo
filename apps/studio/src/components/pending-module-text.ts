import { createContext, useContext, useSyncExternalStore } from "react";
import type { Workspace } from "../model";

/**
 * A file's text an edit is about to write, announced before the write parses
 * and saves it — so a view that remembers what it showed for that text (the
 * canvas, for an undo) draws it in the gesture's own frame, while the parse and
 * the save wait until that frame has painted. Held outside React state: an
 * announcement re-renders only what reads it, never the whole editor.
 */
export interface AnnouncedText {
  filePath: string;
  text: string;
}

export class PendingModuleText {
  private current: AnnouncedText | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly get = (): AnnouncedText | null => this.current;

  announce(filePath: string, text: string): void {
    this.set({ filePath, text });
  }

  /** Over once `workspace` holds the announced text. */
  settle(workspace: Workspace | null): void {
    const current = this.current;
    if (current && workspace?.documents.get(current.filePath)?.loaded.text === current.text) this.set(null);
  }

  /** Over: the write it announced did not land. */
  withdraw(): void {
    if (this.current) this.set(null);
  }

  private set(next: AnnouncedText | null): void {
    this.current = next;
    for (const listener of this.listeners) listener();
  }
}

export const PendingModuleTextContext = createContext<PendingModuleText | null>(null);

/** The text announced for a file, if any. */
export function usePendingModuleText(): AnnouncedText | null {
  const store = useContext(PendingModuleTextContext);
  return useSyncExternalStore(store?.subscribe ?? noSubscription, store?.get ?? nothing);
}

const noSubscription = () => () => undefined;
const nothing = () => null;
