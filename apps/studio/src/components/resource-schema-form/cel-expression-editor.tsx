import Editor, { type OnMount } from "@monaco-editor/react";
import { Maximize2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useCelFieldSource } from "../../language/cel-field-context";
import {
  bindCelField,
  CEL_FIELD_LANGUAGE_ID,
  registerCelFieldLanguage,
  type CelFieldBinding,
} from "../../language/cel-field-provider";
import { useMonacoTheme } from "../../theme/color-mode";
import { defineTeloThemes, teloThemeName } from "../views/source/monaco-theme";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog";
import { useOwnedEditorText } from "../use-owned-editor-text";
import { useControlName } from "./field-naming";
import type { CelFieldTarget } from "./types";

type MonacoEditor = Parameters<OnMount>[0];

interface CelExpressionEditorProps {
  /** The tag the scalar is written under, without its `!`. */
  tag: string;
  value: string;
  onValueChange: (next: string) => void;
  onBlur?: () => void;
  /** The site this expression is written at — what its scope is resolved for. */
  target: CelFieldTarget & { path: string };
  className?: string;
  /** The editor opened from the expand button: tall, and with no button of its own. */
  large?: boolean;
  /** Take focus once mounted: the tag was chosen on a picker elsewhere. */
  autoFocus?: boolean;
}

const LINE_HEIGHT = 19;
/** Breathing room inside the box. Given to MONACO rather than to the wrapper so
 *  it is part of `contentHeight` — the height then follows the content exactly,
 *  instead of the wrapper adding space Monaco does not know about and leaving a
 *  one-line field looking bottom-heavy. */
const PADDING_Y = 4;
/** Left inset for the text. With line numbers, folding and the glyph margin all
 *  off, the decorations gutter is the only thing between the border and the
 *  first character, and zeroing it put the text flush against the border. */
const PADDING_X = 8;
/** Lines shown before the box stops growing and scrolls. */
const MAX_LINES = 8;
const MAX_HEIGHT = LINE_HEIGHT * MAX_LINES + PADDING_Y * 2;
/** The expanded editor's fixed height. */
const LARGE_HEIGHT = 360;

/**
 * A tagged scalar holding CEL — a `!cel` body, or text with `${{ }}` holes —
 * with the completions the module's engine resolves for this exact site,
 * inside whichever expression the cursor is in.
 *
 * The alternative — a plain text box — is what the field had, and it made the
 * editor the one surface where an author writing CEL has no idea what is in
 * scope, while the same names are offered a keystroke away in the source view.
 * Nothing here models the scope: the candidates come from the engine the
 * module is edited against, so the list is the same claim `telo check` makes.
 */
export function CelExpressionEditor({
  tag,
  value,
  onValueChange,
  onBlur,
  target,
  className,
  large = false,
  autoFocus = false,
}: CelExpressionEditorProps) {
  const focusOnMount = useRef(autoFocus);
  const monacoTheme = teloThemeName(useMonacoTheme());
  const owned = useOwnedEditorText(value, onValueChange);
  const name = useControlName();
  const [height, setHeight] = useState(large ? LARGE_HEIGHT : LINE_HEIGHT + PADDING_Y * 2);
  const [expanded, setExpanded] = useState(false);
  const onBlurRef = useRef(onBlur);
  onBlurRef.current = onBlur;
  const latest = useRef({ tag, onValueChange });
  latest.current = { tag, onValueChange };
  const uriRef = useRef<string | undefined>(undefined);
  const source = useCelFieldSource();
  const binding: CelFieldBinding | undefined = source
    ? {
        session: source.session,
        site: { modulePath: source.modulePath, resource: target.resource, path: target.path, tag },
      }
    : undefined;
  const bindingRef = useRef(binding);
  bindingRef.current = binding;

  // Re-bound on every render: the same field can move to another resource or
  // path while the model stays (a selection change re-renders the form), and a
  // stale binding would resolve the scope of the field the user just left.
  useEffect(() => {
    const uri = uriRef.current;
    if (uri) bindCelField(uri, binding);
  });

  useEffect(
    () => () => {
      const uri = uriRef.current;
      if (uri) bindCelField(uri, undefined);
    },
    [],
  );

  const handleMount: OnMount = (editor: MonacoEditor, monaco) => {
    registerCelFieldLanguage(monaco);
    const model = editor.getModel();
    if (model) {
      uriRef.current = model.uri.toString();
      bindCelField(model.uri.toString(), bindingRef.current);
      monaco.editor.setModelLanguage(model, CEL_FIELD_LANGUAGE_ID);
      // A value's line break is `\n` wherever the browser runs; Monaco would write the platform's.
      model.setEOL(monaco.editor.EndOfLineSequence.LF);
    }
    owned.attach(editor);
    if (focusOnMount.current) editor.focus();
    editor.onDidBlurEditorWidget(() => {
      // Trailing breaks mean nothing to an expression; text, where `!interpolate` is, keeps its own.
      const text = editor.getValue();
      const trimmed = text.replace(/\s+$/, "");
      if (latest.current.tag === "cel" && trimmed !== text) latest.current.onValueChange(trimmed);
      onBlurRef.current?.();
    });
    const fit = () =>
      setHeight(
        Math.min(MAX_HEIGHT, Math.max(LINE_HEIGHT + PADDING_Y * 2, editor.getContentHeight())),
      );
    if (large) return;
    fit();
    editor.onDidContentSizeChange(fit);
  };

  return (
    <div
      // Named so a field carrying a diagnostic can colour its frame — Monaco
      // paints its own interior, so the frame is what is left to say it.
      data-cel-box=""
      className={cn(
        "flex items-start overflow-hidden rounded border border-violet-300 bg-violet-50/50 dark:border-violet-700 dark:bg-violet-950/30",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
      <Editor
        height={height}
        language={CEL_FIELD_LANGUAGE_ID}
        theme={monacoTheme}
        beforeMount={defineTeloThemes}
        defaultValue={value}
        onChange={owned.onChange}
        onMount={handleMount}
        options={{
          minimap: { enabled: false },
          ariaLabel: name,
          fontSize: 13,
          "semanticHighlighting.enabled": true,
          lineNumbers: large ? "on" : "off",
          folding: false,
          glyphMargin: false,
          lineDecorationsWidth: PADDING_X,
          lineNumbersMinChars: large ? 3 : 0,
          overviewRulerLanes: 0,
          padding: { top: PADDING_Y, bottom: PADDING_Y },
          scrollBeyondLastLine: false,
          wordWrap: "on",
          scrollbar: { vertical: "auto", horizontal: "hidden", verticalScrollbarSize: 6 },
          renderLineHighlight: "none",
          automaticLayout: true,
          // Only the scope's names, never words scraped from the buffer: a
          // suggestion that came from the text the author just typed is a
          // suggestion nothing checked.
          wordBasedSuggestions: "off",
          quickSuggestions: true,
          suggestOnTriggerCharacters: true,
          tabSize: 2,
          // Fixed to the viewport, which a dialog's own transform would move: inside
          // the expanded editor its widgets stay in the editor instead.
          fixedOverflowWidgets: !large,
        }}
      />
      </div>
      {!large && (
        <>
          <button
            type="button"
            onClick={() => setExpanded(true)}
            aria-label={`Expand ${name ?? "expression"}`}
            data-tooltip="Edit in a larger editor"
            className="m-0.5 shrink-0 rounded p-1 text-violet-500 hover:bg-violet-100 hover:text-violet-700 dark:text-violet-400 dark:hover:bg-violet-900/50"
          >
            <Maximize2 className="size-3.5" />
          </button>
          <Dialog open={expanded} onOpenChange={setExpanded}>
            <DialogContent className="sm:max-w-3xl">
              <DialogHeader>
                <DialogTitle className="text-sm">{name ?? "Expression"}</DialogTitle>
              </DialogHeader>
              <CelExpressionEditor
                large
                tag={tag}
                value={value}
                onValueChange={onValueChange}
                onBlur={onBlur}
                target={target}
              />
            </DialogContent>
          </Dialog>
        </>
      )}
    </div>
  );
}
