import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModuleViewData, ParsedResource } from "../../model";
import { PickCanvas } from "./pick-canvas";
import type { TopologyViewProps } from "./topology/topology-view";
import { getAllByTooltip } from "../../test-support/tooltip-queries";

// The list is dragged with a pointer, which jsdom lays nothing out for: the
// body's own handlers are reached as it is handed them.
const body = vi.hoisted(() => ({ props: null as TopologyViewProps | null }));
vi.mock("./topology/views/EntriesView", async (original) => {
  const { EntriesView } = await original<typeof import("./topology/views/EntriesView")>();
  return {
    EntriesView: (props: TopologyViewProps) => {
      body.props = props;
      return <EntriesView {...props} />;
    },
  };
});

const serverSchema = {
  type: "object",
  properties: {
    listen: { title: "Listen address", type: "string" },
    mounts: {
      title: "Mounts",
      "x-telo-topology-role": "entries",
      type: "array",
      items: {
        title: "Mount",
        type: "object",
        properties: {
          path: { "x-telo-topology-role": "matcher", type: "string" },
          mount: {
            "x-telo-topology-role": "handler",
            "x-telo-ref": { kind: "Telo.Mount", use: "dependency" },
          },
        },
      },
    },
  },
};

const viewData = {
  manifest: { kind: "Application", metadata: { name: "app" }, resources: [], targets: [], imports: [] },
  kinds: new Map(),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function ui(
  resource: ParsedResource,
  onUpdateResource: PickCanvasHandler,
  onRemoveField: () => void = () => undefined,
  schema: Record<string, unknown> = serverSchema,
) {
  return (
    <PickCanvas
      viewData={viewData}
      resource={resource}
      schema={schema}
      resolvedResources={[]}
      onUpdateResource={onUpdateResource}
      onCreateAndLink={() => undefined}
      onSelectResource={() => undefined}
      onSelect={() => undefined}
      onRemoveField={onRemoveField}
      onMoveField={() => undefined}
      onRelocateField={() => undefined}
      onBackgroundClick={() => undefined}
      hideHeader
    />
  );
}

type PickCanvasHandler = TopologyViewProps["onUpdateResource"];

const server = (fields: Record<string, unknown>, name = "server") =>
  ({ kind: "Acme.Server", name, fields }) as ParsedResource;

function canvas(
  fields: Record<string, unknown>,
  onUpdateResource = vi.fn(),
  onRemoveField: () => void = () => undefined,
) {
  render(ui(server(fields), onUpdateResource, onRemoveField));
  return onUpdateResource;
}

function typeListen(value: string) {
  const listen = screen.getByRole("textbox");
  fireEvent.change(listen, { target: { value } });
  act(() => vi.advanceTimersByTime(250));
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a resource with an entry list in the detail panel", () => {
  it("shows the entries under the field's title and every other field in the form", () => {
    canvas({});
    expect(screen.getByRole("region", { name: "Mounts" })).toBeTruthy();
    expect(screen.getByText(/No mounts yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Add mount/ })).toBeTruthy();
    expect(screen.getAllByText("Listen address").length).toBeGreaterThan(0);
    expect(screen.queryByText("No entries yet.")).toBeNull();
  });

  it("keeps an entry added just before a field edit, and the field edit just before an entry", () => {
    const update = canvas({});
    fireEvent.click(screen.getByRole("button", { name: /Add mount/ }));
    expect(update).toHaveBeenLastCalledWith("Acme.Server", "server", { mounts: [{}] });

    // The host has not re-derived the resource yet: the form still builds on the add.
    typeListen(":8080");
    expect(update).toHaveBeenLastCalledWith("Acme.Server", "server", {
      listen: ":8080",
      mounts: [{}],
    });

    fireEvent.click(screen.getByRole("button", { name: /Add mount/ }));
    expect(update).toHaveBeenLastCalledWith("Acme.Server", "server", {
      listen: ":8080",
      mounts: [{}, {}],
    });
  });

  it("does not bring back an entry removed before the host has re-derived the resource", () => {
    const remove = vi.fn();
    const update = canvas({ mounts: [{ path: "/a" }, { path: "/b" }] }, vi.fn(), remove);
    fireEvent.click(getAllByTooltip(document.body, "Remove this entry")[0]);
    expect(remove).toHaveBeenCalledWith({ kind: "Acme.Server", name: "server" }, "/mounts/0");

    typeListen(":8080");
    expect(update).toHaveBeenLastCalledWith("Acme.Server", "server", {
      listen: ":8080",
      mounts: [{ path: "/b" }],
    });
  });

  it("keeps an entry added while the host was still answering an earlier field edit", () => {
    const update = vi.fn();
    const view = render(ui(server({}), update));
    typeListen(":1");
    fireEvent.click(screen.getByRole("button", { name: /Add mount/ }));
    view.rerender(ui(server({ listen: ":1" }), update));
    typeListen(":12");
    expect(update).toHaveBeenLastCalledWith("Acme.Server", "server", { listen: ":12", mounts: [{}] });
  });

  it("follows a change the host made itself, and builds on it", () => {
    const update = vi.fn();
    const view = render(ui(server({ listen: ":1", mounts: [{ path: "/a" }] }), update));
    view.rerender(ui(server({ listen: ":2", mounts: [{ path: "/b" }] }), update));
    expect(screen.getByRole("textbox")).toHaveValue(":2");
    fireEvent.click(screen.getByRole("button", { name: /Add mount/ }));
    expect(update).toHaveBeenLastCalledWith("Acme.Server", "server", {
      listen: ":2",
      mounts: [{ path: "/b" }, {}],
    });
  });

  it("writes a pending field edit over the resource's latest entries when the selection leaves for another kind", () => {
    const update = vi.fn();
    const view = render(ui(server({ mounts: [{ path: "/a" }, { path: "/b" }] }, "one"), update));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: ":1" } });
    // The other kind's entries are another field, so its form excludes another.
    const other = {
      type: "object",
      properties: {
        listen: { title: "Listen address", type: "string" },
        routes: { ...serverSchema.properties.mounts, title: "Routes" },
      },
    };
    view.rerender(ui(server({ mounts: [{ path: "/a" }] }, "one"), update));
    view.rerender(
      ui({ kind: "Acme.Other", name: "two", fields: { routes: [] } } as unknown as ParsedResource, update, undefined, other),
    );
    expect(update.mock.calls).toEqual([["Acme.Server", "one", { listen: ":1", mounts: [{ path: "/a" }] }]]);
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it("keeps a reorder made before the host has re-derived the resource", () => {
    const update = vi.fn();
    render(ui(server({ mounts: [{ path: "/a" }, { path: "/b" }] }), update));
    act(() => body.props!.onMoveField!({ kind: "Acme.Server", name: "server" }, "/mounts/0", 1));
    typeListen(":8080");
    expect(update).toHaveBeenLastCalledWith("Acme.Server", "server", {
      listen: ":8080",
      mounts: [{ path: "/b" }, { path: "/a" }],
    });
  });

  it("keeps a relocation made before the host has re-derived the resource", () => {
    const update = vi.fn();
    render(ui(server({ mounts: [{ path: "/a" }, { path: "/b", mounts: [] }] }), update));
    act(() => body.props!.onRelocateField!({ kind: "Acme.Server", name: "server" }, "/mounts/0", "/mounts/1/mounts", 0));
    typeListen(":8080");
    expect(update).toHaveBeenLastCalledWith("Acme.Server", "server", {
      listen: ":8080",
      mounts: [{ path: "/b", mounts: [{ path: "/a" }] }],
    });
  });
});

describe("a write the body makes with a placement", () => {
  it("reaches the host with the placement it was given", () => {
    const update = canvas({});
    const place = { pointer: "/resources/2", toIndex: 1 };
    act(() => body.props?.onUpdateResource("Acme.Server", "server", { listen: ":1" }, place));
    expect(update).toHaveBeenLastCalledWith("Acme.Server", "server", { listen: ":1" }, place);
  });
});
