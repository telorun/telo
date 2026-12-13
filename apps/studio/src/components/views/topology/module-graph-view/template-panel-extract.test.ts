import type { ModuleGraph } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it, vi } from "vitest";
import type { ParsedResource } from "../../../../model";
import { extractFromDetailPanel } from "./TemplateCanvas";
import type { TemplateGraph } from "./template-graph";

const definition = {
  kind: "Telo.Definition",
  name: "App",
  fields: {
    capability: "Telo.Runnable",
    resources: [
      { kind: "Acme.Poller", metadata: { name: "poller" }, job: { kind: "Acme.Job", retries: 1 } },
      { kind: "Acme.Other", metadata: { name: "other" } },
    ],
    run: "poller",
  },
} as ParsedResource;

const template = {
  kindId: "Acme.App",
  name: "App",
  definition: { kind: "Telo.Definition", metadata: { name: "App" } } as unknown as ResourceManifest,
  graph: { nodes: [], edges: [], regions: [], kinds: [] } as unknown as ModuleGraph,
} as TemplateGraph;

const viewData = { manifest: { resources: [definition] } };

describe("the detail panel's extract", () => {
  it("on a template entry writes a resources entry after its host, in one placed write", () => {
    const write = vi.fn();
    const handled = extractFromDetailPanel(
      template,
      true,
      viewData,
      { kind: "Telo.Definition", name: "App" },
      "/resources/0/job",
      "retrying",
      write,
    );
    expect(handled).toBe(true);
    expect(write).toHaveBeenCalledOnce();
    const [kind, name, fields, place] = write.mock.calls[0]!;
    expect([kind, name]).toEqual(["Telo.Definition", "App"]);
    expect((fields.resources as unknown[]).at(-1)).toEqual({
      kind: "Acme.Job",
      metadata: { name: "retrying" },
      retries: 1,
    });
    expect(place).toEqual({ pointer: "/resources/2", toIndex: 1 });
  });

  it("on a module-level selection is left to the module's own extraction", () => {
    const write = vi.fn();
    const handled = extractFromDetailPanel(
      template,
      true,
      viewData,
      { kind: "Acme.Poller", name: "poller" },
      "/job",
      "retrying",
      write,
    );
    expect(handled).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});
