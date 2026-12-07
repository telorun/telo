import { beforeEach, describe, expect, it } from "vitest";
import { loadSettings } from "./storage";
import { LOCAL_KEYS } from "./storage-keys";

beforeEach(() => {
  window.localStorage.clear();
});

describe("settings field migration", () => {
  it("reads a stored templatesBaseUrl as startersBaseUrl", () => {
    window.localStorage.setItem(
      LOCAL_KEYS.settings,
      JSON.stringify({ templatesBaseUrl: "https://x.dev/gallery" }),
    );
    const settings = loadSettings() as unknown as Record<string, unknown>;
    expect(settings.startersBaseUrl).toBe("https://x.dev/gallery");
    expect("templatesBaseUrl" in settings).toBe(false);
  });

  it("keeps a startersBaseUrl already stored over the legacy field", () => {
    window.localStorage.setItem(
      LOCAL_KEYS.settings,
      JSON.stringify({ templatesBaseUrl: "https://old.dev", startersBaseUrl: "https://new.dev" }),
    );
    expect(loadSettings()?.startersBaseUrl).toBe("https://new.dev");
  });

  it("drops the runner list and its selection an earlier Studio kept, and the older adapter-keyed shape", () => {
    window.localStorage.setItem(
      LOCAL_KEYS.settings,
      JSON.stringify({
        hubUrl: "https://hub.test",
        runners: [{ id: "telo-cloud" }],
        activeRunnerId: "telo-cloud",
        activeRunAdapterId: "docker-api",
        runAdapterConfig: {},
      }),
    );
    expect(loadSettings()).toEqual({ hubUrl: "https://hub.test" });
  });
});
