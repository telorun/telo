import { act, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeEditor } from "./code-editor";

// Reproduces the wrapper's value semantics: a `value` differing from the
// editor's text is written over it (and closes the suggest widget).
const harness = vi.hoisted(() => ({
  text: "",
  rewrites: 0,
  edits: 0,
  emit: null as null | ((next: string) => void),
}));

vi.mock("@monaco-editor/react", async () => {
  const React = await import("react");
  return {
    default: function FakeEditor(props: {
      value?: string;
      defaultValue?: string;
      onChange?: (v: string) => void;
      onMount?: (editor: unknown, monaco: unknown) => void;
    }) {
      const ready = React.useRef(false);
      if (!ready.current) {
        ready.current = true;
        harness.text = props.value ?? props.defaultValue ?? "";
      }
      React.useEffect(() => {
        harness.emit = (next) => {
          harness.text = next;
          props.onChange?.(next);
        };
        const editor = {
          getValue: () => harness.text,
          getModel: () => ({
            getPositionAt: (o: number) => ({ lineNumber: 1, column: o + 1 }),
            uri: { toString: () => "inmemory://x" },
            setEOL: () => {},
          }),
          executeEdits: (_s: string, edits: { range: { startColumn: number; endColumn: number }; text: string }[]) => {
            harness.edits++;
            const [{ range, text }] = edits;
            const t = harness.text;
            harness.text = t.slice(0, range.startColumn - 1) + text + t.slice(range.endColumn - 1);
            props.onChange?.(harness.text);
          },
          onDidBlurEditorWidget: () => ({}),
        };
        props.onMount?.(editor, {
          editor: { setModelLanguage: () => {}, EndOfLineSequence: { LF: 0 } },
          languages: { getLanguages: () => [] },
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      React.useEffect(() => {
        if (props.value !== undefined && props.value !== harness.text) {
          harness.rewrites++;
          harness.text = props.value;
        }
      });
      return null;
    },
  };
});

vi.mock("../theme/color-mode", () => ({ useMonacoTheme: () => "light" }));

afterEach(() => {
  harness.rewrites = 0;
  harness.edits = 0;
});

describe("CodeEditor owns its text while typed in", () => {
  it("keeps every key when the parent re-sends older values in bursts, and still follows an outside change", () => {
    const seen: string[] = [];
    let setOuter: (v: string) => void = () => {};
    function Parent() {
      const [value, setValue] = useState("");
      setOuter = setValue;
      return <CodeEditor value={value} onValueChange={(n) => seen.push(n)} />;
    }
    render(<Parent />);

    const typed = ["r", "re", "req", "requ", "reque"];
    act(() => typed.forEach((t) => harness.emit?.(t)));
    // The parent catches up late, oldest first, in one burst.
    act(() => typed.slice(0, 4).forEach((t) => setOuter(t)));
    expect(harness.text).toBe("reque");
    act(() => harness.emit?.("request"));
    act(() => setOuter("reque"));
    expect(harness.text).toBe("request");
    expect(harness.rewrites).toBe(0);
    expect(seen.at(-1)).toBe("request");

    act(() => setOuter("request.body"));
    expect(harness.text).toBe("request.body");
    expect(harness.rewrites).toBe(0);
  });
});
