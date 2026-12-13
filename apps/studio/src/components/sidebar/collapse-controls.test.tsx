import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LOCAL_KEYS } from "../../storage-keys";
import { CollapsedRail, CollapseButton } from "./CollapseControls";
import { useSidebarCollapsed } from "./use-sidebar-collapsed";

function Harness() {
  const [collapsed, setCollapsed] = useSidebarCollapsed();
  return collapsed ? (
    <CollapsedRail onExpand={() => setCollapsed(false)} />
  ) : (
    <>
      <div>Explorer content</div>
      <CollapseButton onCollapse={() => setCollapsed(true)} />
    </>
  );
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe("sidebar collapse", () => {
  it("collapses to the expand button, persists across a remount, and expands again", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const collapse = screen.getByRole("button", { name: "Collapse explorer" });
    expect(collapse).toHaveAttribute("aria-expanded", "true");

    await user.click(collapse);
    expect(screen.queryByText("Explorer content")).not.toBeInTheDocument();
    const expand = screen.getByRole("button", { name: "Expand explorer" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(expand).toHaveTextContent("Expand");
    expect(window.localStorage.getItem(LOCAL_KEYS.sidebarCollapsed)).toBe("true");

    cleanup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Expand explorer" }));
    expect(screen.getByText("Explorer content")).toBeInTheDocument();
    expect(window.localStorage.getItem(LOCAL_KEYS.sidebarCollapsed)).toBeNull();
  });
});
