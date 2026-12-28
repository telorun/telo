import { useEffect, useRef, type ReactNode } from "react";

/** A question whose yes is the button that stands out; Escape is a no. */
export function QuestionDialog({ title, detail, no, yes, onNo, onYes }: { title: string; detail: string; no: string; yes: string; onNo: () => void; onYes: () => void }) {
  return (
    <EditorDialog title={title} onClose={onNo}>
      <p>{detail}</p>
      <div className="telo-dashboard-buttons">
        <button type="button" onClick={onNo}>
          {no}
        </button>
        <button type="button" className="telo-dashboard-main" onClick={onYes}>
          {yes}
        </button>
      </div>
    </EditorDialog>
  );
}

/** A dialog over the page, which holds the focus and closes with Escape. */
export function EditorDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current!.showModal();
    return () => opener?.focus?.();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="telo-dashboard-editor telo-dashboard-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
