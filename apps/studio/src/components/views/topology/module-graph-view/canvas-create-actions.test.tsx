import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyCanvasActions } from "./CanvasCreateActions";

afterEach(cleanup);

describe("an empty module canvas", () => {
  it("starts with importing when nothing is imported", () => {
    const onAddImport = vi.fn();
    render(<EmptyCanvasActions hasImports={false} onAddResource={vi.fn()} onAddImport={onAddImport} />);
    expect(screen.getByText(/Start by importing a module/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add import/ }));
    expect(onAddImport).toHaveBeenCalledOnce();
  });

  it("starts with a resource once something is imported", () => {
    const onAddResource = vi.fn();
    render(<EmptyCanvasActions hasImports onAddResource={onAddResource} onAddImport={vi.fn()} />);
    expect(screen.queryByText(/Start by importing/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Add resource/ }));
    expect(onAddResource).toHaveBeenCalledOnce();
  });
});
