import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModuleViewData, Selection } from "../model";
import { DetailPanel } from "./DetailPanel";

afterEach(cleanup);

const serverSchema = {
  type: "object",
  properties: {
    mounts: {
      title: "Mounts",
      type: "array",
      items: { title: "Mount", type: "object", properties: { path: { type: "string" } } },
    },
  },
};
const server = { kind: "Acme.Server", name: "server" };
const viewData = {
  manifest: {
    kind: "Application",
    metadata: { name: "app" },
    resources: [{ ...server, fields: { mounts: [{ path: "/a" }] }, sourceFile: "/t.yaml" }],
    targets: [],
    imports: [],
  },
  kinds: new Map([
    ["Acme.Server", { fullKind: "Acme.Server", schema: serverSchema, capability: "Telo.Service" }],
  ]),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

const selection: Selection = {
  resource: server,
  pointer: "/mounts/0",
  schema: serverSchema.properties.mounts.items,
};

describe("the header of an entry's selection", () => {
  it("reads in words, and its resource name goes back to the resource", () => {
    const onSelectResource = vi.fn();
    render(
      <DetailPanel
        selectedResource={server}
        canvasResource={null}
        selection={selection}
        viewData={viewData}
        registry={null}
        readOnly={false}
        onSourceEdit={() => undefined}
        onExtractInline={() => undefined}
        onInlineReference={() => undefined}
        onUpdateResource={() => undefined}
        onSelectResource={onSelectResource}
        onSelect={() => undefined}
        onCreateAndLink={() => undefined}
      />,
    );
    expect(screen.getByText("Mount 1")).toBeInTheDocument();
    expect(screen.queryByText(/\/mounts\/0/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "server" }));
    expect(onSelectResource).toHaveBeenCalledWith("Acme.Server", "server");
  });
});
