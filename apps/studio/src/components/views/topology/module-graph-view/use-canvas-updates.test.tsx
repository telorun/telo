// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useCanvasBusy, useCanvasWrites } from "./use-canvas-updates";

// The hooks are driven directly: through the canvas, each step would need an engine's
// model and a solved layout of its own, and these are the three inputs they decide on.
interface Props {
  text: string;
  graph: object;
  /** The engine's model was read from `text`. */
  current?: boolean;
  drawn?: boolean;
  failed?: boolean;
}

let writes: ReturnType<typeof useCanvasWrites>;

function Harness({ text, graph, current = true, drawn = true, failed = false }: Props) {
  writes = useCanvasWrites(text);
  const busy = useCanvasBusy({
    writes,
    moduleText: text,
    writtenText: text,
    engineGraph: graph,
    modelIsCurrent: () => current,
    drawn,
    failed,
    shownAlready: false,
  });
  return (
    <p data-testid="busy" data-canvas={busy.canvas}>
      {busy.hosts.map((host) => host.name).join(",")}
    </p>
  );
}

const boxes = () => screen.getByTestId("busy").textContent;
const canvas = () => screen.getByTestId("busy").getAttribute("data-canvas");
const server = { kind: "Acme.Server", name: "server" };

/** A write the test answers when it chooses. */
function heldWrite() {
  let answer = () => {};
  const done = new Promise<void>((resolve) => {
    answer = resolve;
  });
  return { write: () => done, answer: () => act(async () => answer()) };
}

describe("what the canvas marks as being updated", () => {
  afterEach(cleanup);

  it("marks the written box until a model of the new text is drawn", async () => {
    const before = {};
    const view = render(<Harness text="a" graph={before} />);
    const held = heldWrite();
    act(() => writes.track([server], held.write));
    await waitFor(() => expect(boxes()).toBe("server"));

    view.rerender(<Harness text="b" graph={before} current={false} />);
    await held.answer();
    expect(boxes()).toBe("server");

    view.rerender(<Harness text="b" graph={{}} drawn={false} />);
    expect(boxes()).toBe("server");

    view.rerender(<Harness text="b" graph={{}} />);
    await waitFor(() => expect(boxes()).toBe(""));
  });

  it("clears once a write is answered having changed nothing", async () => {
    render(<Harness text="a" graph={{}} />);
    const held = heldWrite();
    act(() => writes.track([server], held.write));
    await waitFor(() => expect(boxes()).toBe("server"));

    await held.answer();
    await waitFor(() => expect(boxes()).toBe(""));
  });

  it("clears when the new graph cannot be laid out", async () => {
    const before = {};
    const view = render(<Harness text="a" graph={before} />);
    const held = heldWrite();
    act(() => writes.track([server], held.write));
    await waitFor(() => expect(boxes()).toBe("server"));

    view.rerender(<Harness text="b" graph={before} current={false} failed />);
    await held.answer();
    await waitFor(() => expect(boxes()).toBe(""));
  });

  it("marks the canvas as a whole for a change no box is known for", async () => {
    const before = {};
    const view = render(<Harness text="a" graph={before} />);
    view.rerender(<Harness text="b" graph={before} current={false} />);
    await waitFor(() => expect(canvas()).toBe("true"));

    view.rerender(<Harness text="b" graph={{}} />);
    await waitFor(() => expect(canvas()).toBe("false"));
    expect(boxes()).toBe("");
  });

  it("marks nothing for a model that arrived ahead of the text it was read from", async () => {
    const view = render(<Harness text="a" graph={{}} />);
    const ahead = {};
    view.rerender(<Harness text="a" graph={ahead} />);
    view.rerender(<Harness text="b" graph={ahead} />);
    // The veil of a write shows after the same delay, so the chip has had its chance.
    const held = heldWrite();
    act(() => writes.track([server], held.write));
    await waitFor(() => expect(boxes()).toBe("server"));
    expect(canvas()).toBe("false");
  });

  it("clears when a second write changes nothing before the first one's model is drawn", async () => {
    const view = render(<Harness text="a" graph={{}} />);
    const first = heldWrite();
    act(() => writes.track([server], first.write));
    await waitFor(() => expect(boxes()).toBe("server"));
    await first.answer();

    const next = {};
    view.rerender(<Harness text="b" graph={next} drawn={false} />);
    const second = heldWrite();
    act(() => writes.track([server], second.write));
    await second.answer();

    view.rerender(<Harness text="b" graph={next} />);
    await waitFor(() => expect(boxes()).toBe(""));
  });
});
