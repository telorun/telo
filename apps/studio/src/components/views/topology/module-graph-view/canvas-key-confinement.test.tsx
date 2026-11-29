import { ReactFlow, type Node } from "@xyflow/react";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { confineFlowKeysTo } from "./canvas-key-confinement";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(cleanup);

const nodes: Node[] = [{ id: "a", position: { x: 0, y: 0 }, data: {}, selected: true }];

function App({ onDelete }: { onDelete: (n: Node[]) => void }) {
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  useEffect(() => (canvas ? confineFlowKeysTo(canvas) : undefined), [canvas]);
  return (
    <div>
      <div ref={setCanvas} style={{ width: 400, height: 300 }}>
        <ReactFlow nodes={nodes} edges={[]} onNodesDelete={onDelete} deleteKeyCode={["Delete", "Backspace"]}>
          <div data-testid="on-canvas" tabIndex={0} />
        </ReactFlow>
      </div>
      <aside>
        <div data-testid="monaco" className="native-edit-context" tabIndex={0} />
      </aside>
    </div>
  );
}

async function press(target: Element, key: string): Promise<KeyboardEvent> {
  const code = key === " " ? "Space" : key;
  const down = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, composed: true });
  act(() => {
    target.dispatchEvent(down);
  });
  // The key must be held across a render, as React Flow reads it as state.
  await new Promise((r) => setTimeout(r, 10));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, code, bubbles: true, composed: true }));
  return down;
}

describe("React Flow keys are confined to the canvas", () => {
  it("leaves Space and Backspace from an editor outside the canvas alone and deletes nothing", async () => {
    const onDelete = vi.fn();
    const { getByTestId } = render(<App onDelete={onDelete} />);
    const editor = getByTestId("monaco");
    expect((await press(editor, " ")).defaultPrevented).toBe(false);
    expect((await press(editor, "Backspace")).defaultPrevented).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("still acts on Space and Backspace from the canvas", async () => {
    const onDelete = vi.fn();
    const { getByTestId } = render(<App onDelete={onDelete} />);
    const onCanvas = getByTestId("on-canvas");
    expect((await press(onCanvas, " ")).defaultPrevented).toBe(true);
    await press(onCanvas, "Backspace");
    await vi.waitFor(() => expect(onDelete).toHaveBeenCalled());
  });
});
