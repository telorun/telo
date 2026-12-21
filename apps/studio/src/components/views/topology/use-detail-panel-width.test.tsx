// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LOCAL_KEYS } from "../../../storage-keys";
import { useDetailPanelWidth } from "./use-detail-panel-width";

// jsdom lays nothing out: the box to measure is handed in, a 500px panel in a 1200px row.
const box = {
  getBoundingClientRect: () => ({ width: 500 }),
  parentElement: { getBoundingClientRect: () => ({ width: 1200 }) },
};

function Harness() {
  const frame = useRef(box);
  const { width, startDrag, reset } = useDetailPanelWidth(frame);
  return (
    <div data-testid="frame" data-width={width ?? "natural"}>
      <div role="separator" onPointerDown={startDrag} onDoubleClick={reset} />
    </div>
  );
}

const widthOf = () => screen.getByTestId("frame").getAttribute("data-width");

// jsdom's pointer events carry no coordinates, so mouse events stand in under the pointer names.
function pointer(target: Element | Window, type: string, clientX: number) {
  fireEvent(target, new MouseEvent(type, { clientX, bubbles: true }));
}

function drag(from: number, to: number) {
  pointer(screen.getByRole("separator"), "pointerdown", from);
  pointer(window, "pointermove", to);
  pointer(window, "pointerup", to);
}

describe("useDetailPanelWidth", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(cleanup);

  it("keeps its natural width until dragged, then keeps the dragged one", () => {
    render(<Harness />);
    expect(widthOf()).toBe("natural");
    drag(800, 700);
    expect(widthOf()).toBe("600");
    expect(window.localStorage.getItem(LOCAL_KEYS.detailPanelWidth)).toBe("600");
  });

  it("starts from the stored width", () => {
    window.localStorage.setItem(LOCAL_KEYS.detailPanelWidth, "640");
    render(<Harness />);
    expect(widthOf()).toBe("640");
  });

  it("never goes below the minimum, nor leaves the canvas less than its room", () => {
    render(<Harness />);
    drag(800, 3000);
    expect(widthOf()).toBe("320");
    drag(800, -3000);
    expect(widthOf()).toBe("840");
  });

  it("returns to its natural width on a double-click", () => {
    window.localStorage.setItem(LOCAL_KEYS.detailPanelWidth, "640");
    render(<Harness />);
    fireEvent.doubleClick(screen.getByRole("separator"));
    expect(widthOf()).toBe("natural");
    expect(window.localStorage.getItem(LOCAL_KEYS.detailPanelWidth)).toBeNull();
  });
});
