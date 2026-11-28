// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { render, type Rendered } from "./harness.js";
import { reportTimeZone } from "../src/browser/time-zone-report.js";

let rendered: Rendered | undefined;
const detect = (zone: string) =>
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: zone } as Intl.ResolvedDateTimeFormatOptions);
const clearCookie = () => {
  document.cookie = "telo-time-zone=; Path=/; Max-Age=0";
};
beforeEach(clearCookie);
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.restoreAllMocks();
  clearCookie();
});

describe("the browser's report of its zone", () => {
  it("writes the detected zone to the cookie when it differs, and nothing when it already holds it", () => {
    detect("Asia/Tokyo");
    expect(reportTimeZone()).toEqual({ detected: "Asia/Tokyo", changed: true });
    expect(document.cookie).toBe("telo-time-zone=Asia/Tokyo");
    expect(reportTimeZone()).toEqual({ detected: "Asia/Tokyo", changed: false });
  });

  describe("the page's own report", () => {
    const AT = "2026-11-05T23:30:00Z";
    const inZone = (zone: string) => new Intl.DateTimeFormat(["en"], { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(AT));
    const tokyo = inZone("Asia/Tokyo");
    const warsaw = inZone("Europe/Warsaw");
    const pages = {
      "/": { title: "Home", children: [{ type: "time", value: { value: AT }, relative: false }] as never },
      "/other": { title: "Other", children: [{ type: "text", text: "Other" }] as never },
    };
    // The renderer's boot: the report before the first request.
    const boot = async (choice?: string) => {
      reportTimeZone();
      rendered = await render({ path: "/", pages, timeZone: "Europe/Warsaw", ...(choice === undefined ? {} : { timeZoneChoice: choice }) });
      return rendered;
    };
    const appRequests = () => rendered!.requests.filter((request) => request === "GET /_telo/ui/app").length;
    const drawn = () => rendered!.part("time").textContent;
    const otherTab = (zone: string) => {
      document.cookie = `telo-time-zone=${zone}; Path=/`;
    };
    const focus = async () => {
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      await rendered!.settle();
    };
    const pageshow = async (persisted: boolean) => {
      await act(async () => {
        window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
      });
      await rendered!.settle();
    };
    const moveTo = async (path: string) => {
      await act(async () => {
        window.history.pushState(null, "", path);
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await rendered!.settle();
    };

    it("is answered with the report at the first visit, with no revalidation", async () => {
      detect("Asia/Tokyo");
      await boot();
      expect(appRequests()).toBe(1);
      expect(drawn()).toBe(tokyo);
    });

    it("leaves the application's own choice winning at the first visit, with no revalidation", async () => {
      detect("Asia/Tokyo");
      await boot("Europe/Warsaw");
      expect(appRequests()).toBe(1);
      expect(drawn()).toBe(warsaw);
    });

    it("revalidates the held documents once at the next request when another tab rewrote the cookie", async () => {
      detect("Asia/Tokyo");
      await boot();
      otherTab("Europe/Warsaw");
      await moveTo("/other");
      expect(appRequests()).toBe(2);
      await moveTo("/");
      expect(appRequests()).toBe(2);
      expect(drawn()).toBe(warsaw);
    });

    it("sends nothing at a focus with the cookie unchanged, and puts its own report back over a foreign one without revalidating", async () => {
      detect("Asia/Tokyo");
      await boot();
      const before = rendered!.requests.length;
      await focus();
      expect(rendered!.requests).toHaveLength(before);
      otherTab("Europe/Warsaw");
      await focus();
      expect(document.cookie).toBe("telo-time-zone=Asia/Tokyo");
      expect(rendered!.requests).toHaveLength(before);
    });

    it("revalidates to a 304 and redraws nothing where the application's own choice wins", async () => {
      detect("Asia/Tokyo");
      await boot("Europe/Warsaw");
      const page = rendered!.part("time");
      otherTab("Asia/Seoul");
      await moveTo("/other");
      expect(appRequests()).toBe(2);
      await moveTo("/");
      expect(rendered!.part("time").textContent).toBe(warsaw);
      expect(page.textContent).toBe(warsaw);
      expect(drawn()).toBe(warsaw);
    });

    it("re-reports a zone that moved while open at a focus, and revalidates once", async () => {
      detect("Europe/Warsaw");
      await boot();
      expect(drawn()).toBe(warsaw);
      detect("Asia/Tokyo");
      await focus();
      expect(document.cookie).toBe("telo-time-zone=Asia/Tokyo");
      expect(appRequests()).toBe(2);
      expect(drawn()).toBe(tokyo);
    });

    it("revalidates at a persisted pageshow after the zone changed, and not at one that was not restored", async () => {
      detect("Asia/Tokyo");
      await boot();
      detect("Europe/Warsaw");
      await pageshow(false);
      expect(appRequests()).toBe(1);
      await pageshow(true);
      expect(appRequests()).toBe(2);
      expect(drawn()).toBe(warsaw);
    });
  });
});
