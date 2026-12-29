import { describe, expect, it } from "vitest";
import { appRelativePath } from "../src/fragment-mount.js";

describe("the path of a request an application under a prefix sends", () => {
  it.each([
    ["without the prefix the page names", "/team/api/analytics", "/team", "/api/analytics"],
    ["as it is where a proxy removed the prefix", "/api/analytics", "/team", "/api/analytics"],
    ["as it is where only a segment begins alike", "/teams/api", "/team", "/teams/api"],
    ["as it is for an application at the root", "/api/analytics", undefined, "/api/analytics"],
    ["as the root where nothing follows the prefix", "/team", "/team", "/"],
  ])("is read %s", (name, path, mount, expected) => {
    expect(appRelativePath(path, mount)).toBe(expected);
  });
});
