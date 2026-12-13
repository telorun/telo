import { expect, it } from "vitest";

import { outputPlaceholder } from "./output-placeholder";

it("does not say a run adopted after a reload printed nothing, since its earlier output is not held", () => {
  expect(outputPlaceholder({ status: { kind: "exited", code: 0 }, adopted: true })).toBe(
    "Output from before this page loaded is not shown here.",
  );
  expect(outputPlaceholder({ status: { kind: "exited", code: 0 } })).toBe("This run produced no output here.");
});
