import { describe, expect, it } from "vitest";
import { clearWiring, markWiring } from "./wire-marks";

function canvasOf(...ids: string[]): HTMLElement {
  const canvas = document.createElement("div");
  for (const id of ids) {
    const node = document.createElement("div");
    node.className = "react-flow__node";
    node.dataset.id = id;
    canvas.appendChild(node);
  }
  return canvas;
}

const nodeOf = (canvas: HTMLElement, id: string) => canvas.querySelector(`[data-id="${id}"]`)!;

describe("a wire in hand", () => {
  it("marks the boxes that take it, and the others and its own source as not", () => {
    const canvas = canvasOf("from", "yes", "no");
    markWiring(canvas, "from", (id) => id === "yes");
    expect(canvas.hasAttribute("data-wiring")).toBe(true);
    expect(nodeOf(canvas, "yes").hasAttribute("data-wire-valid")).toBe(true);
    expect(nodeOf(canvas, "no").hasAttribute("data-wire-invalid")).toBe(true);
    expect(nodeOf(canvas, "from").hasAttribute("data-wire-invalid")).toBe(true);
  });

  it("has a card follow the box holding it and never outline it as a target", () => {
    const canvas = canvasOf("from", "open", "open-card", "shut", "shut-card");
    const holderOf = (id: string) => (id.endsWith("-card") ? id.replace("-card", "") : id);
    markWiring(canvas, "from", (id) => id === "open", holderOf);
    expect(nodeOf(canvas, "open").hasAttribute("data-wire-valid")).toBe(true);
    expect(nodeOf(canvas, "open-card").hasAttribute("data-wire-valid")).toBe(false);
    expect(nodeOf(canvas, "open-card").hasAttribute("data-wire-invalid")).toBe(false);
    expect(nodeOf(canvas, "shut").hasAttribute("data-wire-invalid")).toBe(true);
    expect(nodeOf(canvas, "shut-card").hasAttribute("data-wire-invalid")).toBe(true);
  });

  it("leaves no mark once the wire is let go", () => {
    const canvas = canvasOf("from", "yes");
    markWiring(canvas, "from", () => true);
    clearWiring(canvas);
    expect(canvas.hasAttribute("data-wiring")).toBe(false);
    expect(canvas.querySelector("[data-wire-valid], [data-wire-invalid]")).toBeNull();
  });
});
