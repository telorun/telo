import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TeloVersionControl } from "./TeloVersionControl";

afterEach(() => {
  cleanup();
});

describe("the telo version menu", () => {
  it("names a pinned local engine '(local)' before the menu has been opened", () => {
    const pinned = "0.144.0+unreleased";
    render(
      <TeloVersionControl
        language={{
          kind: "running",
          status: { version: pinned, pinned: true, starting: false, reason: { kind: "pinned" } },
          statusOf: () => ({ version: pinned, pinned: true, starting: false }),
          teloVersion: pinned,
          setTeloVersion: async () => undefined,
          markVersions: async () => ({ versions: [{ version: pinned, bundled: true, cached: true }] }),
          retry: async () => undefined,
        }}
      />,
    );

    expect(screen.getByRole("combobox", { name: "Telo version to edit against" }).textContent).toBe("0.144.0 (local)");
  });
});
