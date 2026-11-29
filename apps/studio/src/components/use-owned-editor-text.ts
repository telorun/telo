import { useCallback, useEffect, useRef } from "react";

/** What the hook needs of a Monaco editor. */
interface Position {
  lineNumber: number;
  column: number;
}
export interface OwnedTextEditor {
  getValue(): string;
  getModel(): { getPositionAt(offset: number): Position } | null;
  executeEdits(
    source: string,
    edits: {
      range: {
        startLineNumber: number;
        startColumn: number;
        endLineNumber: number;
        endColumn: number;
      };
      text: string;
    }[],
  ): unknown;
}

const MAX_PENDING = 200;

/**
 * Keeps a Monaco editor the owner of its text while it is being typed in.
 * The wrapper's `value` prop rewrites the model whenever it differs from the
 * editor, so a parent re-rendering late with an older value overwrote newer
 * keystrokes and closed the suggest widget. Instead the editor is mounted with
 * `defaultValue`, and a `value` from outside is applied only when it is neither
 * the editor's text nor a text the editor emitted and is still waiting to hear
 * back; the apply is a minimal splice, so cursor and widgets survive.
 */
export function useOwnedEditorText(value: string, onValueChange: (next: string) => void) {
  const editorRef = useRef<OwnedTextEditor | null>(null);
  const pendingRef = useRef<string[]>([]);
  const applyingRef = useRef(false);
  const onValueChangeRef = useRef(onValueChange);
  onValueChangeRef.current = onValueChange;

  const sync = useCallback((incoming: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    const current = editor.getValue();
    if (incoming === current) {
      pendingRef.current = [];
      return;
    }
    const echoed = pendingRef.current.indexOf(incoming);
    if (echoed >= 0) {
      pendingRef.current = pendingRef.current.slice(echoed + 1);
      return;
    }
    const model = editor.getModel();
    if (!model) return;
    let start = 0;
    while (start < current.length && start < incoming.length && current[start] === incoming[start]) start++;
    let endCurrent = current.length;
    let endIncoming = incoming.length;
    while (endCurrent > start && endIncoming > start && current[endCurrent - 1] === incoming[endIncoming - 1]) {
      endCurrent--;
      endIncoming--;
    }
    const from = model.getPositionAt(start);
    const to = model.getPositionAt(endCurrent);
    const range = {
      startLineNumber: from.lineNumber,
      startColumn: from.column,
      endLineNumber: to.lineNumber,
      endColumn: to.column,
    };
    applyingRef.current = true;
    try {
      editor.executeEdits("external", [{ range, text: incoming.slice(start, endIncoming) }]);
    } finally {
      applyingRef.current = false;
    }
    pendingRef.current = [];
  }, []);

  useEffect(() => sync(value), [value, sync]);

  const attach = useCallback(
    (editor: OwnedTextEditor) => {
      editorRef.current = editor;
      sync(value);
    },
    // Mount-time only: later values arrive through the effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sync],
  );

  const onChange = useCallback((next: string | undefined) => {
    if (applyingRef.current) return;
    const text = next ?? "";
    pendingRef.current.push(text);
    if (pendingRef.current.length > MAX_PENDING) pendingRef.current.shift();
    onValueChangeRef.current(text);
  }, []);

  return { attach, onChange };
}
