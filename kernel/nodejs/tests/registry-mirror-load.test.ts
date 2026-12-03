import { beforeEach, describe, expect, it, vi } from "vitest";

import { Kernel } from "../src/kernel.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";

const settings = vi.hoisted(() => ({ values: {} as Record<string, string | undefined> }));
vi.mock("../src/host-env.js", async (original) => ({
  ...(await original<typeof import("../src/host-env.js")>()),
  processSetting: (name: string) => settings.values[name],
}));

describe("a load with a malformed mirror setting", () => {
  beforeEach(() => {
    settings.values = {};
  });

  it.each([
    ["TELO_OCI_MIRRORS", "ghcr.example", "ERR_OCI_MIRRORS_INVALID"],
    ["TELO_SOURCE_MIRROR", "mirror.example", "ERR_SOURCE_MIRROR_INVALID"],
  ])("is refused over %s before anything is read", async (name, value, code) => {
    settings.values[name] = value;
    const source = new MemorySource();
    const read = vi.spyOn(source, "read");
    const kernel = new Kernel({ env: {}, sources: [source] });
    await expect(kernel.load("memory:///app.yaml")).rejects.toMatchObject({ code });
    expect(read).not.toHaveBeenCalled();
  });
});
