/** What the launcher script is served with. */
export interface LauncherConfig {
  /** The button's accessible name and the frame's title, in the request's language. */
  label: string;
  lang?: string;
  /** The origins besides the application's own allowed to frame it, or any. */
  ancestors: "*" | readonly string[];
  /** The address of the page the window shows, under the mount. */
  page: string;
  /** The button's glyph as a `data:` URL; a speech bubble when not given. */
  icon?: string;
  /** The theme's and tokens' custom properties, as rules of `.root`. */
  styles: string;
  /** The viewport width below which the window fills it. */
  compactBelow: string;
}

/**
 * The script a host site loads. It is served as this function's own source text,
 * so it reads nothing from outside itself: no import, no name of this file.
 */
export function launcher(config: LauncherConfig, script: HTMLScriptElement): void {
  const source = new URL(script.src);
  const address = source.origin + source.pathname;
  const mount = source.pathname.slice(0, -"/_telo/ui/launcher.js".length);
  const origin = window.location.origin;
  if (config.ancestors !== "*" && origin !== source.origin && !config.ancestors.includes(origin)) {
    console.error(
      `${address} draws no button: ${origin} is not among the sites allowed to frame this application. Add "${origin}" to \`frameAncestors\` of its UiReact.App.`,
    );
    return;
  }
  const provider = script.getAttribute("data-token-provider");
  const key = `telo.ui:${source.origin}${mount || "/"}:launcher`;
  const glyphOf = (paths: string) =>
    `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`)}")`;
  const openGlyph = config.icon === undefined ? glyphOf('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>') : `url("${config.icon}")`;
  const closeGlyph = glyphOf('<path d="M18 6 6 18M6 6l12 12"/>');
  const css = `${config.styles}
.root { position: fixed; bottom: 1rem; inset-inline-end: 1rem; z-index: 2147483000; font-family: var(--telo-font-body, system-ui, sans-serif); }
.button { display: grid; place-items: center; width: 3.5rem; height: 3.5rem; margin: 0; padding: 0; border: 0; cursor: pointer; border-radius: var(--telo-radius-full, 9999px); background: var(--telo-color-accent, #1f1f1f); color: var(--telo-color-accent-text, #fff); box-shadow: var(--telo-shadow-md, 0 4px 12px rgb(0 0 0 / 25%)); }
.button:focus-visible { outline: 2px solid var(--telo-color-accent, #1f1f1f); outline-offset: 2px; }
.glyph { width: 1.5rem; height: 1.5rem; background: currentColor; -webkit-mask: var(--glyph) center / contain no-repeat; mask: var(--glyph) center / contain no-repeat; }
.window { position: fixed; bottom: 5.5rem; inset-inline-end: 1rem; box-sizing: border-box; width: min(24rem, calc(100vw - 2rem)); height: min(36rem, calc(100vh - 6.5rem)); height: min(36rem, calc(100dvh - 6.5rem)); overflow: hidden; border: 1px solid var(--telo-color-border, #ddd); border-radius: var(--telo-radius-lg, 0.875rem); background: var(--telo-color-background, #fff); box-shadow: var(--telo-shadow-md, 0 4px 12px rgb(0 0 0 / 25%)); }
.window[hidden] { display: none; }
.window iframe { display: block; width: 100%; height: 100%; border: 0; }
@media (width < ${config.compactBelow}) {
  .window { top: 0; inset-inline: 0; width: auto; height: auto; border: 0; border-radius: 0; }
}`;

  const draw = () => {
    const host = document.createElement("div");
    host.setAttribute("data-telo-launcher", "");
    // Set through the object model, which a host page's style policy allows.
    host.style.setProperty("all", "initial");
    const shadow = host.attachShadow({ mode: "open" });
    if ("adoptedStyleSheets" in shadow && "replaceSync" in CSSStyleSheet.prototype) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      shadow.adoptedStyleSheets = [sheet];
    } else {
      const style = document.createElement("style");
      style.textContent = css;
      (shadow as ShadowRoot).append(style);
    }
    const root = document.createElement("div");
    root.className = "root";
    root.dir = window.getComputedStyle(document.documentElement).direction === "rtl" ? "rtl" : "ltr";
    if (config.lang !== undefined) root.lang = config.lang;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button";
    button.setAttribute("aria-label", config.label);
    button.setAttribute("aria-controls", "telo-launcher-window");
    const glyph = document.createElement("span");
    glyph.className = "glyph";
    glyph.setAttribute("aria-hidden", "true");
    button.append(glyph);
    const pane = document.createElement("div");
    pane.className = "window";
    pane.id = "telo-launcher-window";
    // The button first, so that tabbing on from it enters the window.
    root.append(button, pane);
    shadow.append(root);

    let frame: HTMLIFrameElement | undefined;
    // Which user's frame is on show: an answer for an earlier one is dropped.
    let generation = 0;
    let shown = false;
    const openFrame = () => {
      frame = document.createElement("iframe");
      frame.title = config.label;
      frame.setAttribute("allow", "clipboard-write");
      if (provider !== null) frame.setAttribute("name", "telo:token-provider");
      frame.src = source.origin + mount + config.page + source.search;
      pane.append(frame);
    };
    const remember = () => {
      try {
        if (shown) window.sessionStorage.setItem(key, "open");
        else window.sessionStorage.removeItem(key);
      } catch {
        // Storage refused: the window is just closed again on the next page.
      }
    };
    const show = (open: boolean) => {
      shown = open;
      if (open && !frame) openFrame();
      pane.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      glyph.style.setProperty("--glyph", open ? closeGlyph : openGlyph);
      remember();
    };
    button.addEventListener("click", () => show(!shown));
    root.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !shown) return;
      show(false);
      button.focus();
    });

    const answer = async (name: string): Promise<{ token?: string | null }> => {
      const provide = (window as unknown as Record<string, unknown>)[name];
      if (typeof provide !== "function") {
        console.error(`${address}: data-token-provider names "${name}", which is no function of this page.`);
        return {};
      }
      try {
        const token: unknown = await provide.call(window);
        if (token === null || (typeof token === "string" && token !== "")) return { token };
        console.error(`${address}: "${name}" answered neither a token nor null.`);
      } catch (error) {
        console.error(`${address}: "${name}" failed, so nobody was told who is signed in.`, error);
      }
      return {};
    };
    window.addEventListener("message", (event) => {
      if (provider === null || !frame || event.source !== frame.contentWindow || event.origin !== source.origin) return;
      if ((event.data as { type?: unknown } | null)?.type !== "telo:token-request") return;
      const port = event.ports[0];
      if (!port) return;
      const asked = generation;
      void answer(provider).then((reply) => {
        if (asked === generation) port.postMessage(reply);
        port.close();
      });
    });
    window.addEventListener("telo:user-changed", () => {
      generation += 1;
      if (!frame) return;
      // A new element, so the old document is gone and no history entry is added.
      frame.remove();
      frame = undefined;
      if (shown) openFrame();
    });

    let remembered = false;
    try {
      remembered = window.sessionStorage.getItem(key) === "open";
    } catch {
      // Storage refused: the window starts closed.
    }
    show(remembered);
    document.body.append(host);
  };

  if (document.body) draw();
  else document.addEventListener("DOMContentLoaded", draw, { once: true });
}

/** The script as served: the function's source, called with its configuration. */
export function launcherScript(config: LauncherConfig): string {
  return `(${launcher.toString()})(${JSON.stringify(config)}, document.currentScript);\n`;
}
