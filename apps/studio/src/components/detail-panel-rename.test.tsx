import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModuleViewData } from "../model";
import { DetailPanel } from "./DetailPanel";

afterEach(cleanup);

const server = { kind: "Acme.Server", name: "server" };
const viewData = {
  manifest: {
    kind: "Application",
    metadata: { name: "app" },
    resources: [
      { ...server, fields: {}, sourceFile: "/t.yaml" },
      { kind: "Acme.Server", name: "other", fields: {}, sourceFile: "/t.yaml" },
    ],
    targets: [],
    imports: [],
  },
  kinds: new Map([
    [
      "Acme.Server",
      { fullKind: "Acme.Server", schema: { type: "object", properties: {} }, capability: "Telo.Service" },
    ],
  ]),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function panel(props: { readOnly?: boolean; onRename?: (name: string) => Promise<string | null> }) {
  return (
    <DetailPanel
      selectedResource={server}
      canvasResource={null}
      selection={null}
      viewData={viewData}
      registry={null}
      readOnly={props.readOnly ?? false}
      onSourceEdit={() => undefined}
      onExtractInline={() => undefined}
      onInlineReference={() => undefined}
      onUpdateResource={() => undefined}
      onSelectResource={() => undefined}
      onSelect={() => undefined}
      onCreateAndLink={() => undefined}
      onRename={props.onRename}
    />
  );
}

const rename = (to: string) => {
  if (!screen.queryByLabelText("New name")) fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  fireEvent.change(screen.getByLabelText("New name"), { target: { value: to } });
  fireEvent.keyDown(screen.getByLabelText("New name"), { key: "Enter" });
};

describe("renaming a resource from the detail panel", () => {
  it("is not offered read-only or without an engine", () => {
    render(panel({ readOnly: true, onRename: async () => null }));
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    cleanup();
    render(panel({}));
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });

  it("refuses a bad or taken name in words without asking the engine", async () => {
    const onRename = vi.fn(async () => null);
    render(panel({ onRename }));
    rename("Bad Name");
    expect(await screen.findByText(/Use letters, digits and underscores/)).toBeInTheDocument();
    rename("other");
    expect(await screen.findByText("'other' is already declared in this module.")).toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("asks the engine once however often Enter is pressed while it answers", async () => {
    let answer: (refusal: string | null) => void = () => undefined;
    const onRename = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)));
    render(panel({ onRename }));
    rename("fresh");
    fireEvent.keyDown(screen.getByLabelText("New name"), { key: "Enter" });
    fireEvent.keyDown(screen.getByLabelText("New name"), { key: "Enter" });
    expect(onRename).toHaveBeenCalledTimes(1);
    answer("Try again.");
    expect(await screen.findByText("Try again.")).toBeInTheDocument();
  });

  it("shows the engine's refusal, and closes once the rename lands", async () => {
    const onRename = vi
      .fn<(name: string) => Promise<string | null>>()
      .mockResolvedValueOnce("Cannot rename here.");
    render(panel({ onRename }));
    rename("fresh");
    expect(await screen.findByText("Cannot rename here.")).toBeInTheDocument();
    onRename.mockResolvedValueOnce(null);
    fireEvent.keyDown(screen.getByLabelText("New name"), { key: "Enter" });
    await waitFor(() => expect(screen.queryByLabelText("New name")).toBeNull());
    expect(onRename).toHaveBeenLastCalledWith("fresh");
  });
});
