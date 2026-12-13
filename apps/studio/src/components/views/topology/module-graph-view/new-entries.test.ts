import type { GraphNewEntry } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { newEntryChoices } from "./new-entries";
import type { WireSite } from "./wire";

const site = (...paths: string[]): WireSite =>
  ({ spellings: paths.map((concretePath) => ({ concretePath, refs: [] })) }) as unknown as WireSite;

const entry = (path: string, unfilled: string[], variant?: string, variantLabel?: string): GraphNewEntry => ({
  path,
  members: [],
  unfilled,
  ...(variant ? { variant } : {}),
  ...(variantLabel ? { variantLabel } : {}),
});

describe("the add menu's new entries", () => {
  it("keeps Empty and drops a shape that is only another spelling of the reference", () => {
    // What the engine states for an Application's `targets:`.
    const entries = [
      entry("targets[1]", ["targets[1].ref"], "ref"),
      entry("targets[1]", ["targets[1].invoke"], "invoke"),
    ];
    const choices = newEntryChoices(entries, site("targets[1]", "targets[1].ref", "targets[1].invoke"));
    expect(choices.map((c) => c.label)).toEqual(["Empty"]);
  });

  it("keeps a shape that needs something the link items cannot fill", () => {
    const entries = [
      entry("steps[0]", ["steps[0].invoke"], "invoke"),
      entry("steps[0]", ["steps[0].if"], "if+then", "if"),
    ];
    const choices = newEntryChoices(entries, site("steps[0].invoke"));
    expect(choices.map((c) => c.label)).toEqual(["Empty", "if"]);
  });

  it("keeps a complete entry", () => {
    const choices = newEntryChoices([entry("list[0]", [], "a", "Complete")], site("list[0].ref"));
    expect(choices.map((c) => c.label)).toEqual(["Complete"]);
  });
});
