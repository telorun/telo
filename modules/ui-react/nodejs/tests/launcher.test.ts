// @vitest-environment jsdom
// What the launcher draws and keeps. Its messages with the frame are a browser's
// alone: this document gives a frame in a shadow root no window.
import { afterEach, describe, expect, it } from "vitest";
import { launcherScript, type LauncherConfig } from "../src/launcher-script.js";

const APP = "https://chat.example.com";
const config: LauncherConfig = { label: "Chat with us", ancestors: [window.location.origin], page: "/support", styles: "", compactBelow: "40rem" };

/** Run the script as served, as the tag `<script src="…/launcher.js{query}">` would. */
function load(options: { config?: Partial<LauncherConfig>; app?: string; query?: string; provider?: string; console?: Pick<Console, "error"> } = {}) {
  const script = document.createElement("script");
  script.src = `${options.app ?? APP}/admin/_telo/ui/launcher.js${options.query ?? ""}`;
  if (options.provider) script.setAttribute("data-token-provider", options.provider);
  const source = launcherScript({ ...config, ...options.config });
  // The served text itself, so what it reads from outside its function would fail here.
  new Function("document", "window", "console", source)(
    new Proxy(document, { get: (target, key) => (key === "currentScript" ? script : bound(target, key)) }),
    window,
    options.console ?? console,
  );
  return document.querySelector("[data-telo-launcher]")?.shadowRoot;
}
const bound = (target: Document, key: string | symbol) => {
  const value = Reflect.get(target, key) as unknown;
  return typeof value === "function" ? value.bind(target) : value;
};

afterEach(() => {
  document.body.innerHTML = "";
  window.sessionStorage.clear();
});

describe("the launcher script", () => {
  const frameOf = (root: ShadowRoot) => root.querySelector("iframe") as HTMLIFrameElement;
  const button = (root: ShadowRoot) => root.querySelector("button") as HTMLButtonElement;

  it("draws nothing on a site not allowed, naming the origin to add", () => {
    const errors: string[] = [];
    const report = { error: (message: string) => void errors.push(message) };
    expect(load({ config: { ancestors: ["https://shop.example.com"] }, query: "?product=kettle", console: report })).toBeUndefined();
    const origin = window.location.origin;
    expect(errors).toEqual([
      `${APP}/admin/_telo/ui/launcher.js draws no button: ${origin} is not among the sites allowed to frame this application. Add "${origin}" to \`frameAncestors\` of its UiReact.App.`,
    ]);
    expect(load({ config: { ancestors: "*" } })).toBeDefined();
  });

  it("draws on the application's own origin alone where it lists no site", () => {
    const errors: string[] = [];
    const report = { error: (message: string) => void errors.push(message) };
    expect(load({ config: { ancestors: [] }, console: report })).toBeUndefined();
    expect(errors).toHaveLength(1);
    expect(load({ config: { ancestors: [] }, app: window.location.origin, console: report })).toBeDefined();
    expect(errors).toHaveLength(1);
  });

  it("names the frame as one whose tokens it answers only when the script names a function", () => {
    const root = load({ provider: "getChatToken" })!;
    button(root).click();
    expect(frameOf(root).getAttribute("name")).toBe("telo:token-provider");
  });

  it("creates the frame at the first opening only, passing its own query on, and says whether it is open", () => {
    const root = load({ query: "?product=kettle&productId=7" })!;
    expect([button(root).getAttribute("aria-label"), button(root).getAttribute("aria-expanded"), frameOf(root)]).toEqual(["Chat with us", "false", null]);
    button(root).click();
    const frame = frameOf(root);
    expect([frame.src, frame.title, frame.getAttribute("allow"), frame.getAttribute("name")]).toEqual([
      `${APP}/admin/support?product=kettle&productId=7`,
      "Chat with us",
      "clipboard-write",
      null,
    ]);
    expect(button(root).getAttribute("aria-expanded")).toBe("true");
    button(root).click();
    button(root).click();
    expect(frameOf(root)).toBe(frame);
    frame.parentElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect([button(root).getAttribute("aria-expanded"), frame.parentElement!.hidden]).toEqual(["false", true]);
  });

  it("is open or closed as left, under a session storage key of the application's address", () => {
    const first = load()!;
    button(first).click();
    expect(window.sessionStorage.getItem(`telo.ui:${APP}/admin:launcher`)).toBe("open");
    document.body.innerHTML = "";
    const next = load()!;
    expect([button(next).getAttribute("aria-expanded"), frameOf(next) !== null]).toEqual(["true", true]);
    button(next).click();
    document.body.innerHTML = "";
    expect(button(load()!).getAttribute("aria-expanded")).toBe("false");
  });
});
