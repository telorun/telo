import { describe, expect, it, vi } from "vitest";
import { landRename, type PlannedRename } from "./resource-rename";

function plan(text = "kind: Acme.Task\nmetadata: { name: fresh }\n") {
  return {
    files: [{ filePath: "/ws/telo.yaml", text }],
    apply: vi.fn(() => null),
    revert: vi.fn(),
  } satisfies PlannedRename;
}

const host = () => ({
  paused: () => null as string | null,
  ownerOf: () => "/ws/telo.yaml" as string | undefined,
  commit: vi.fn(async (): Promise<string | null> => null),
});

describe("landing a rename", () => {
  it("changes nothing when a file belongs to no module", async () => {
    const p = plan();
    const h = { ...host(), ownerOf: () => undefined };
    expect(await landRename(p, h)).toContain("belongs to no module");
    expect(p.apply).not.toHaveBeenCalled();
    expect(h.commit).not.toHaveBeenCalled();
  });

  it("changes nothing when editing was paused while the engine answered", async () => {
    const p = plan();
    const h = { ...host(), paused: () => "The agent is working." };
    expect(await landRename(p, h)).toBe("The agent is working.");
    expect(p.apply).not.toHaveBeenCalled();
  });

  it("puts the models back when the commit fails, in words or by throwing", async () => {
    const p = plan();
    const h = host();
    h.commit.mockResolvedValueOnce("Failed to save /ws/telo.yaml: disk full");
    expect(await landRename(p, h)).toContain("disk full");
    expect(p.revert).toHaveBeenCalledTimes(1);
    h.commit.mockRejectedValueOnce(new Error("gone"));
    await expect(landRename(p, h)).rejects.toThrow("gone");
    expect(p.revert).toHaveBeenCalledTimes(2);
  });

  it("applies and commits, and answers null", async () => {
    const p = plan();
    const h = host();
    expect(await landRename(p, h)).toBeNull();
    expect(p.apply).toHaveBeenCalledTimes(1);
    expect(p.revert).not.toHaveBeenCalled();
  });
});
