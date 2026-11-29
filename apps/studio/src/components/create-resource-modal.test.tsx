import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AvailableKind } from "../model";
import { CreateResourceModal } from "./CreateResourceModal";

afterEach(cleanup);

function kind(fullKind: string, capability: string, description?: string): AvailableKind {
  const [alias, kindName] = fullKind.split(".");
  return { fullKind, alias, kindName, capability, schema: {}, categories: [], description };
}

describe("the create-resource dialog", () => {
  const kinds = [
    kind("Acme.Handler", "Telo.Invocable", "Answers one request"),
    kind("Acme.Server", "Telo.Service", "Listens for requests"),
  ];

  it("groups by import, lists entry points first and shows each description", () => {
    render(<CreateResourceModal open onOpenChange={() => undefined} kinds={kinds} onCreate={vi.fn()} />);
    const rows = screen.getAllByRole("button").filter((b) => /Acme\./.test(b.textContent ?? ""));
    expect(rows.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Acme.Server"),
      expect.stringContaining("Acme.Handler"),
    ]);
    expect(screen.getByText("Listens for requests")).toBeTruthy();
  });

  it("searches names and descriptions", () => {
    render(<CreateResourceModal open onOpenChange={() => undefined} kinds={kinds} onCreate={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Search kinds"), { target: { value: "one request" } });
    expect(screen.queryByText("Acme.Server")).toBeNull();
    expect(screen.getByText("Acme.Handler")).toBeTruthy();
  });

  it("offers Add import when there is no kind to create", () => {
    const onAddImport = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <CreateResourceModal
        open
        onOpenChange={onOpenChange}
        kinds={[]}
        onCreate={vi.fn()}
        onAddImport={onAddImport}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Add import/ }));
    expect(onAddImport).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("pre-fills a free name, goes back by a named button, and reopens on the kind list", () => {
    const onCreate = vi.fn();
    const { rerender } = render(
      <CreateResourceModal open onOpenChange={() => undefined} kinds={kinds} takenNames={["server"]} onCreate={onCreate} />,
    );
    fireEvent.click(screen.getByText("Acme.Server"));
    expect(screen.getByText("Name it, then create it.")).toBeTruthy();
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("server2");
    fireEvent.click(screen.getByRole("button", { name: "Back to kinds" }));
    expect(screen.getByLabelText("Search kinds")).toBeTruthy();
    fireEvent.click(screen.getByText("Acme.Server"));
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(onCreate).toHaveBeenCalledWith("Acme.Server", "server2", {});
    rerender(<CreateResourceModal open={false} onOpenChange={() => undefined} kinds={kinds} onCreate={onCreate} />);
    rerender(<CreateResourceModal open onOpenChange={() => undefined} kinds={kinds} onCreate={onCreate} />);
    expect(screen.getByLabelText("Search kinds")).toBeTruthy();
  });
});
