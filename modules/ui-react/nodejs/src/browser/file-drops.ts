import { createContext } from "react";

/** A drawn file field, as the window's drop sees it. */
export interface DropField {
  /** The element holding the field, where focus inside it counts as using it. */
  element(): HTMLElement | null;
  /** Whether the field is drawn: content a condition hides stays mounted. */
  shown(): boolean;
  /** Files dropped on the window and handed to this field, unjudged. */
  take(files: File[]): void;
  /** Whether files dragged over the window would land on this field. */
  dropping(dropping: boolean): void;
}

const carriesFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");

/**
 * The drop of files anywhere on the window, owned by the renderer: one
 * document-level listener of drags and drops while any file field is mounted,
 * and none otherwise, so a drop then reaches the browser untouched. The
 * target is among the fields of the topmost interactive layer — the last open
 * modal's, else those outside every modal — the one with the focus, else the
 * one used last, else the first in document order. A drop an element already
 * took (`defaultPrevented`) is left alone.
 */
export class FileDrops {
  private readonly fields = new Set<DropField>();
  private used: DropField | undefined;
  private marked: DropField | undefined;

  /** Register a mounted field; the returned function unregisters it. */
  register(field: DropField): () => void {
    this.fields.add(field);
    if (this.fields.size === 1) this.attach();
    return () => {
      this.fields.delete(field);
      if (this.used === field) this.used = undefined;
      if (this.marked === field) this.marked = undefined;
      if (this.fields.size === 0) this.detach();
    };
  }

  /** The field was picked into, dropped on, had a file removed or took the focus. */
  use(field: DropField): void {
    this.used = field;
  }

  private attach(): void {
    document.addEventListener("dragover", this.over);
    document.addEventListener("drop", this.drop);
    document.addEventListener("dragleave", this.leave);
    document.addEventListener("dragend", this.end);
  }

  private detach(): void {
    document.removeEventListener("dragover", this.over);
    document.removeEventListener("drop", this.drop);
    document.removeEventListener("dragleave", this.leave);
    document.removeEventListener("dragend", this.end);
  }

  /** The fields a drop may land on, in document order. */
  private eligible(): DropField[] {
    const drawn = [...this.fields].filter((field) => field.shown() && field.element()?.isConnected);
    const modals = [...document.querySelectorAll<HTMLElement>('[data-telo-part="surface"][data-modal="true"]')];
    const top = modals[modals.length - 1];
    const placed = drawn.filter((field) => {
      const element = field.element()!;
      return top === undefined ? !modals.some((modal) => modal.contains(element)) : top.contains(element);
    });
    return placed.sort((a, b) => (a.element()!.compareDocumentPosition(b.element()!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  }

  private target(): DropField | undefined {
    const eligible = this.eligible();
    const focused = document.activeElement;
    return (
      eligible.find((field) => focused !== null && field.element()!.contains(focused)) ??
      (this.used !== undefined && eligible.includes(this.used) ? this.used : undefined) ??
      eligible[0]
    );
  }

  private mark(field: DropField | undefined): void {
    if (this.marked === field) return;
    this.marked?.dropping(false);
    this.marked = field;
    field?.dropping(true);
  }

  private readonly over = (event: DragEvent): void => {
    if (!carriesFiles(event)) return;
    // Over an element that took the drag, no field of the window is its target.
    if (event.defaultPrevented) return this.mark(undefined);
    // The browser's own default, opening the file, is never what a mounted field leaves it to.
    event.preventDefault();
    this.mark(this.target());
  };

  private readonly drop = (event: DragEvent): void => {
    if (!carriesFiles(event)) return;
    if (event.defaultPrevented) return this.mark(undefined);
    event.preventDefault();
    const target = this.target();
    this.mark(undefined);
    const files = [...(event.dataTransfer?.files ?? [])];
    if (target === undefined || files.length === 0) return;
    this.use(target);
    target.take(files);
  };

  /** A drag leaving the window, or ending without a drop. */
  private readonly leave = (event: DragEvent): void => {
    if (event.relatedTarget === null) this.mark(undefined);
  };

  private readonly end = (): void => this.mark(undefined);
}

/** The window's drop of the application drawn; a fresh one where none is provided. */
export const FileDropsContext = createContext(new FileDrops());
