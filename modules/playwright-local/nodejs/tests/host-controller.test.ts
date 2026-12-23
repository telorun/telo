import { expect, it } from "vitest";
import { create } from "../src/host-controller.js";

// `telo run` always answers the `browsers` need, so no manifest reaches this.
it("refuses a host with no browser to start and nowhere to keep one", async () => {
  await expect(
    create({ declaredAs: "Pw.Host", metadata: { name: "browser" }, engine: "chromium", browsersDirectory: null }),
  ).rejects.toMatchObject({
    code: "ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE",
    message: expect.stringMatching(/Pw\.Host "browser".*`executable`.*TELO_HOST_STATE_DIR/),
  });
});
