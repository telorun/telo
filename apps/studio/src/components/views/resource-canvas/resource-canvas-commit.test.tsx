import { makeTaggedSentinel } from "@telorun/templating";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedResource } from "../../../model";
import { DiagnosticsProvider } from "../../diagnostics/DiagnosticsContext";
import { ResourceCanvas } from "./ResourceCanvas";

// Monaco does not run under jsdom; the stand-in reports it was mounted and
// forwards typing the way the real editor does.
vi.mock("../../resource-schema-form/cel-expression-editor", () => ({
  CelExpressionEditor: ({
    value,
    onValueChange,
  }: {
    value: string;
    onValueChange: (next: string) => void;
  }) => (
    <textarea
      data-testid="cel-editor"
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    />
  ),
}));

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const schema = {
  type: "object",
  properties: {
    value: { title: "Value", type: "string", "x-telo-eval": "runtime" },
    note: { title: "Note", type: "string" },
  },
};
const resource = { kind: "Acme.Value", name: "v", fields: {} } as ParsedResource;

function renderCanvas(res: ParsedResource, onUpdateResource = vi.fn()) {
  const ui = (r: ParsedResource) => (
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{ byResource: new Map(), byFile: new Map() }}
      activeFilePaths={[]}
    >
      <ResourceCanvas
        resource={r}
        schema={schema}
        resolvedResources={[]}
        onUpdateResource={onUpdateResource}
        onCreateAndLink={() => undefined}
        onSelectResource={() => undefined}
        onBackgroundClick={() => undefined}
        hideHeader
      />
    </DiagnosticsProvider>
  );
  const view = render(ui(res));
  return { onUpdateResource, rerender: (r: ParsedResource) => view.rerender(ui(r)), unmount: view.unmount };
}

describe("the whole-resource form's value tags", () => {
  it("offers the tags and mounts the CEL editor for a chosen !cel", async () => {
    renderCanvas(resource);
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(
      screen.getByLabelText("How Value is written"),
    );
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(await screen.findByText("!cel"));
    expect(screen.getByTestId("cel-editor")).toBeInTheDocument();
  });
});

describe("the whole-resource form's commits", () => {
  it("writes once after typing pauses", () => {
    const { onUpdateResource } = renderCanvas(resource);
    const note = screen.getByLabelText(/^Note/);
    fireEvent.change(note, { target: { value: "a" } });
    fireEvent.change(note, { target: { value: "ab" } });
    expect(onUpdateResource).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(250));
    expect(onUpdateResource).toHaveBeenCalledTimes(1);
    expect(onUpdateResource).toHaveBeenCalledWith("Acme.Value", "v", { note: "ab" });
  });

  it("writes a pending edit when the form goes away", () => {
    const { onUpdateResource, unmount } = renderCanvas(resource);
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: "x" } });
    unmount();
    expect(onUpdateResource).toHaveBeenCalledWith("Acme.Value", "v", { note: "x" });
  });

  it("writes a pending edit to the resource it was made on when the selection changes", () => {
    const { onUpdateResource, rerender } = renderCanvas(resource);
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: "x" } });
    rerender({ kind: "Acme.Value", name: "other", fields: { note: "o" } } as ParsedResource);
    expect(onUpdateResource).toHaveBeenCalledWith("Acme.Value", "v", { note: "x" });
    expect(screen.getByLabelText(/^Note/)).toHaveValue("o");
  });

  it("keeps newer text when the host answers with an older one", () => {
    const { onUpdateResource, rerender } = renderCanvas(resource);
    const note = screen.getByLabelText(/^Note/);
    fireEvent.change(note, { target: { value: "a" } });
    act(() => vi.advanceTimersByTime(250));
    fireEvent.change(note, { target: { value: "ab" } });
    rerender({ ...resource, fields: { note: "a" } });
    expect(screen.getByLabelText(/^Note/)).toHaveValue("ab");
    act(() => vi.advanceTimersByTime(250));
    expect(onUpdateResource).toHaveBeenLastCalledWith("Acme.Value", "v", { note: "ab" });
  });

  it("follows a change made outside the form, and does not write the old value back", () => {
    const { onUpdateResource, rerender } = renderCanvas({ ...resource, fields: { note: "old" } });
    rerender({ ...resource, fields: { note: "undone" } });
    expect(screen.getByLabelText(/^Note/)).toHaveValue("undone");
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: "undone!" } });
    act(() => vi.advanceTimersByTime(250));
    expect(onUpdateResource.mock.calls).toEqual([["Acme.Value", "v", { note: "undone!" }]]);
  });

  it("ignores a late echo of its own earlier write, and follows an undo back to it", () => {
    const { rerender } = renderCanvas(resource);
    const note = screen.getByLabelText(/^Note/);
    fireEvent.change(note, { target: { value: "a" } });
    act(() => vi.advanceTimersByTime(250));
    fireEvent.change(note, { target: { value: "ab" } });
    act(() => vi.advanceTimersByTime(250));
    rerender({ ...resource, fields: { note: "a" } });
    expect(screen.getByLabelText(/^Note/)).toHaveValue("ab");
    rerender({ ...resource, fields: { note: "ab" } });
    rerender({ ...resource, fields: { note: "a" } });
    expect(screen.getByLabelText(/^Note/)).toHaveValue("a");
  });
});
