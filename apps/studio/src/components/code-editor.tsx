import Editor, { type OnMount } from "@monaco-editor/react";
import type { languages } from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useMonacoTheme } from "../theme/color-mode";
import { defineTeloThemes, teloThemeName } from "./views/source/monaco-theme";
import { useOwnedEditorText } from "./use-owned-editor-text";

interface CodeEditorProps {
  value: string;
  onValueChange: (next: string) => void;
  onBlur?: () => void;
  /** IANA media type (e.g. "application/javascript"). Resolved to a Monaco
   *  language id via Monaco's own language registry at mount time. The editor
   *  holds no table of language ids itself — unknown/missing mime types fall
   *  back to `plaintext`. */
  mimeType?: string;
  height?: string | number;
  readOnly?: boolean;
  className?: string;
  /** Handed the editor and monaco once mounted, for what only the host can do
   *  with them — setting markers on this model, say. The widget keeps owning
   *  its own value and language. */
  onReady?: OnMount;
  /** URI of an existing model to edit instead of one of the widget's own; the
   *  model is its owner's, kept when the widget unmounts. */
  path?: string;
  /** Names the editor for assistive technology. */
  ariaLabel?: string;
}

type Monaco = Parameters<OnMount>[1];

function resolveLanguageId(monaco: Monaco, mimeType: string | undefined): string {
  if (!mimeType) return "plaintext";
  const langs = monaco.languages.getLanguages();
  const byMime = langs.find(
    (lang: languages.ILanguageExtensionPoint) => lang.mimetypes?.includes(mimeType),
  );
  if (byMime) return byMime.id;
  // Monaco's basic-languages registrations are inconsistent — many register
  // no mimetypes at all (sql, markdown, ...) and JavaScript only declares
  // `text/javascript`, not the equally valid `application/javascript`. Fall
  // back to matching the MIME subtype against language id / aliases so that
  // standard IANA media types still light up syntax highlighting.
  const slash = mimeType.indexOf("/");
  if (slash < 0) return "plaintext";
  const subtype = mimeType.slice(slash + 1).toLowerCase().replace(/^x-/, "");
  const byAlias = langs.find(
    (lang: languages.ILanguageExtensionPoint) =>
      lang.id.toLowerCase() === subtype ||
      lang.aliases?.some((a) => a.toLowerCase() === subtype),
  );
  return byAlias?.id ?? "plaintext";
}

export function CodeEditor({
  value,
  onValueChange,
  onBlur,
  mimeType,
  height = 200,
  readOnly = false,
  className,
  onReady,
  path,
  ariaLabel,
}: CodeEditorProps) {
  const onBlurRef = useRef(onBlur);
  useEffect(() => {
    onBlurRef.current = onBlur;
  }, [onBlur]);
  const monacoTheme = teloThemeName(useMonacoTheme());
  const owned = useOwnedEditorText(value, onValueChange);

  type Editor = Parameters<OnMount>[0];
  const [handles, setHandles] = useState<{ editor: Editor; monaco: Monaco } | null>(null);

  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const handleMount: OnMount = (editor, monaco) => {
    editor.onDidBlurEditorWidget(() => onBlurRef.current?.());
    // A field's line break is `\n` wherever the browser runs; a projected document keeps its own.
    if (!path) editor.getModel()?.setEOL(monaco.editor.EndOfLineSequence.LF);
    owned.attach(editor);
    setHandles({ editor, monaco });
    onReadyRef.current?.(editor, monaco);
  };

  useEffect(() => {
    if (!handles) return;
    const model = handles.editor.getModel();
    if (!model) return;
    handles.monaco.editor.setModelLanguage(
      model,
      resolveLanguageId(handles.monaco, mimeType),
    );
  }, [handles, mimeType]);

  return (
    <div
      className={cn(
        "overflow-hidden rounded border border-zinc-300 dark:border-zinc-700",
        className,
      )}
    >
      <Editor
        height={height}
        theme={monacoTheme}
        beforeMount={defineTeloThemes}
        {...(path ? { path, keepCurrentModel: true } : {})}
        defaultValue={value}
        onChange={owned.onChange}
        onMount={handleMount}
        options={{
          minimap: { enabled: false },
          fontSize: 12,
          "semanticHighlighting.enabled": true,
          wordWrap: "off",
          scrollBeyondLastLine: false,
          automaticLayout: true,
          tabSize: 2,
          lineNumbers: "on",
          folding: false,
          readOnly,
          ariaLabel,
          fixedOverflowWidgets: true,
        }}
      />
    </div>
  );
}
