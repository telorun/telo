import * as path from "node:path";
import { describe, expect, it } from "vitest";

import { readDesktopHostNeed } from "../src/desktop/desktop-host-need.js";
import { createLogger } from "../src/logger.js";

const fixtures = path.join(import.meta.dirname, "__fixtures__", "desktop-splash");
const log = createLogger(false);

async function splashOf(name: string) {
  const manifest = path.join(fixtures, `${name}.yaml`);
  const reading = await readDesktopHostNeed(manifest, manifest, {}, log);
  if (reading.kind !== "host") throw new Error(`${name}: no desktop host (${reading.kind})`);
  return reading.need.splashScreen;
}

describe("the desktop host need's splash screen", () => {
  it("is the drawn screen with every default when omitted, its image the application icon", async () => {
    const icon = path.join(fixtures, "icon.png");
    expect(await splashOf("defaults")).toEqual({
      kind: "drawn",
      image: { light: icon, dark: icon },
      text: "Splash",
      background: { light: "#ffffff", dark: "#202020" },
      size: { width: 480, height: 320 },
    });
    expect(await splashOf("no-icon")).toMatchObject({ kind: "drawn", image: "app-icon" });
  });

  it("reads each image and colour per appearance, absolute", async () => {
    expect(await splashOf("themed")).toEqual({
      kind: "drawn",
      image: { light: path.join(fixtures, "icon.png"), dark: path.join(fixtures, "dark.png") },
      text: false,
      background: { light: "#112233", dark: "#112233" },
      size: { width: 640, height: 400 },
    });
  });

  it("is a page of the module, its directory absolute", async () => {
    expect(await splashOf("page")).toEqual({ kind: "page", page: path.join(fixtures, "page"), size: { width: 400, height: 300 } });
  });

  it("is false when turned off", async () => {
    expect(await splashOf("off")).toBe(false);
  });
});
