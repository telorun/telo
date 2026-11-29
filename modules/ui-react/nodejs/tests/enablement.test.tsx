// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expressionOf, rule } from "./delegated-support.js";
import { render, type Rendered } from "./harness.js";
import { buttonOf, call } from "./spec-nodes.js";

let rendered: Rendered | undefined;
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.useRealTimers();
});

const holds = expressionOf("2 > 1");
const fails = expressionOf("1 > 2");
const schema = { type: "object", properties: {} };
const show = (enabled: unknown[], more: Record<string, unknown> = {}) =>
  render({ path: "/", pages: { "/": { title: "Press", children: [buttonOf(call("/api/archive", "Archive", schema, { enabled }), more)] } } });
const reason = () => rendered!.part("tooltip");

describe("a control whose enablement fails", () => {
  it("shows the first failing rule's message in a tooltip on keyboard focus, tied to the button by aria-describedby, and draws nothing beside it", async () => {
    rendered = await show([rule(holds, "Never shown."), rule(fails, "First failing."), rule(fails, "Also failing.")]);
    const button = rendered.part("button");
    expect([button.getAttribute("aria-disabled"), button.hasAttribute("disabled"), button.parentElement!.children.length]).toEqual(["true", false, 1]);
    await rendered.focus(button);
    expect([reason().textContent, button.getAttribute("aria-describedby") === reason().id, reason().getAttribute("role")]).toEqual(["First failing.", true, "tooltip"]);
    expect(document.activeElement).toBe(button);
    await act(async () => button.blur());
    expect(rendered.parts("tooltip")).toEqual([]);
  });

  it("shows the message on hover after the tooltip's delay, and not before", async () => {
    rendered = await show([rule(fails, "Not yet.")]);
    const button = rendered.part("button");
    await act(async () => button.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
    expect(rendered.parts("tooltip")).toEqual([]);
    await act(async () => vi.advanceTimersByTime(300));
    expect(reason().textContent).toBe("Not yet.");
  });

  it("is pressed by neither the pointer, Enter nor Space, and takes the press once every rule holds", async () => {
    rendered = await show([rule(fails, "Wait.")]);
    rendered.answer("/api/archive", () => new Response(null, { status: 204 }));
    const button = rendered.part("button");
    await rendered.click(button);
    await act(async () => {
      for (const key of ["Enter", " "]) {
        button.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        button.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
      }
    });
    expect(rendered.requests.filter((request) => request.startsWith("POST"))).toEqual([]);
    rendered.unmount();
    rendered = await show([rule(holds, "Never shown.")]);
    rendered.answer("/api/archive", () => new Response(null, { status: 204 }));
    await rendered.click(rendered.part("button"));
    expect(rendered.requests.filter((request) => request === "POST /api/archive")).toEqual(["POST /api/archive"]);
  });

  it("shows the reason of an icon-only button as its tooltip, in place of its name, which stays its accessible name", async () => {
    rendered = await show([rule(fails, "Not allowed.")], { button: { type: "icon", icon: null, label: "hidden" } });
    const button = rendered.part("button");
    expect(button.getAttribute("aria-label")).toBe("Archive");
    await rendered.focus(button);
    expect(reason().textContent).toBe("Not allowed.");
  });
});
