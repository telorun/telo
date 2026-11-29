import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParsedResource } from "../../../model";
import { RouterTopologyCanvas } from "./RouterTopologyCanvas";

afterEach(cleanup);

const apiSchema = {
  type: "object",
  properties: {
    routes: {
      title: "Routes",
      "x-telo-topology-role": "entries",
      type: "array",
      items: {
        title: "Route",
        type: "object",
        properties: {
          request: {
            "x-telo-topology-role": "matcher",
            type: "object",
            properties: { path: { type: "string" } },
          },
          handler: { "x-telo-topology-role": "handler", "x-telo-ref": { kind: "Telo.Invocable", use: "call" } },
        },
      },
    },
  },
};

function canvas(fields: Record<string, unknown>) {
  const onUpdateResource = vi.fn();
  const onSelect = vi.fn();
  render(
    <RouterTopologyCanvas
      resource={{ kind: "Acme.Api", name: "api", fields } as ParsedResource}
      schema={apiSchema}
      onUpdateResource={onUpdateResource}
      onSelect={onSelect}
      onBackgroundClick={() => undefined}
      section={{ title: "Routes" }}
    />,
  );
  return { onUpdateResource, onSelect };
}

describe("adding a route", () => {
  it("opens the new route's form at once", () => {
    const { onUpdateResource, onSelect } = canvas({ routes: [{ request: { path: "/a" } }] });
    fireEvent.click(screen.getByRole("button", { name: /Add route/ }));
    expect(onUpdateResource).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: { kind: "Acme.Api", name: "api" },
        pointer: "/routes/1/request",
      }),
    );
  });

  it("reads an unfilled route as new, by the item's own title, not as an empty object", () => {
    canvas({ routes: [{ request: {} }] });
    expect(screen.getByText("New route")).toBeInTheDocument();
    expect(screen.queryByText("Empty object")).toBeNull();
  });
});
