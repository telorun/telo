import * as fs from "node:fs";
import * as path from "node:path";

import type { AdmissionRequest, HostResponse } from "./desktop-admission.js";
import type { DesktopSplashScreen, Themed } from "./desktop-host-need.js";
import { escapeHtml } from "./desktop-startup-pages.js";

/**
 * The splash window's pages (`kernel/specs/desktop-host.md` §5.8), on the host
 * origin under {@link SPLASH_PATH}: the page the host draws from the need's
 * parameters, or the author's directory. No script runs in either — the policy
 * every response carries refuses it — and nothing is pushed to the page.
 */

export const SPLASH_PATH = "/splash/";

const POLICY =
  "default-src 'self'; script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:";

/** The window margin, the gap between image and text and the text's line, in CSS pixels. */
const MARGIN = 32;
const GAP = 16;
const LINE = 30;

const IMAGE_FILES = { light: "image-light.png", dark: "image-dark.png" } as const;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".apng": "image/apng",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

export interface DesktopSplashOptions {
  screen: Exclude<DesktopSplashScreen, false>;
  productName: string;
  /** The helper's built-in icon, a PNG; read when the drawn screen's image is `app-icon`. */
  appIcon?: Uint8Array;
  /** Where a file that cannot be read is reported; the page answers `404`. */
  report: (message: string) => void;
}

export class DesktopSplash {
  private over = false;

  constructor(private readonly options: DesktopSplashOptions) {}

  /** Startup ended: every splash page is `404`. */
  end(): void {
    this.over = true;
  }

  /** A splash page for `request`; `undefined` for a path that is not under {@link SPLASH_PATH}. */
  page(request: AdmissionRequest): HostResponse | undefined {
    if (!request.path.startsWith(SPLASH_PATH)) return undefined;
    if (this.over || (request.method !== "GET" && request.method !== "HEAD")) return notFound();
    const name = request.path.slice(SPLASH_PATH.length);
    const { screen } = this.options;
    return screen.kind === "drawn" ? this.drawn(screen, name) : this.fromDirectory(screen.page, name);
  }

  private drawn(screen: Extract<DesktopSplashScreen, { kind: "drawn" }>, name: string): HostResponse {
    if (name === "") return ok("text/html; charset=utf-8", drawnPage(screen, this.options.productName));
    const appearance = name === IMAGE_FILES.light ? "light" : name === IMAGE_FILES.dark ? "dark" : undefined;
    if (!appearance || !screen.image) return notFound();
    if (screen.image === "app-icon") {
      if (this.options.appIcon) return ok("image/png", this.options.appIcon);
      this.options.report("the helper's icon was not read, so the splash screen has no image to draw");
      return notFound();
    }
    return this.read(screen.image[appearance], "image/png");
  }

  /** The author's directory: confined to it, by name and by what a link resolves to. */
  private fromDirectory(root: string, name: string): HostResponse {
    let relative: string;
    try {
      relative = decodeURIComponent(name === "" ? "index.html" : name);
    } catch {
      return notFound();
    }
    if (relative.includes("\0") || relative.includes("\\") || relative.split("/").includes("..")) return notFound();
    const file = path.resolve(root, relative);
    if (!inside(root, file)) return notFound();
    let real: string;
    try {
      real = fs.realpathSync(file);
      if (!inside(fs.realpathSync(root), real)) return notFound();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return notFound();
      this.options.report(`the splash page cannot read '${file}': ${(err as Error).message}`);
      return notFound();
    }
    return this.read(real, CONTENT_TYPES[path.extname(real).toLowerCase()] ?? "application/octet-stream");
  }

  private read(file: string, contentType: string): HostResponse {
    try {
      if (!fs.statSync(file).isFile()) return notFound();
      return ok(contentType, fs.readFileSync(file));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        this.options.report(`the splash page cannot read '${file}': ${(err as Error).message}`);
      }
      return notFound();
    }
  }
}

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function headers(contentType?: string): Array<readonly [string, string]> {
  return [
    ...(contentType ? ([["Content-Type", contentType]] as const) : []),
    ["Content-Security-Policy", POLICY],
    ["Cache-Control", "no-store"],
    ["Referrer-Policy", "no-referrer"],
    ["X-Content-Type-Options", "nosniff"],
  ];
}

function ok(contentType: string, body: string | Uint8Array): HostResponse {
  return { status: 200, reason: "OK", headers: headers(contentType), body };
}

function notFound(): HostResponse {
  return { status: 404, reason: "Not Found", headers: headers() };
}

/** `#rrggbb` as its three channels. */
function channels(color: string): [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) throw new Error(`the splash screen's background '${color}' is not a #rrggbb colour`);
  return [Number.parseInt(match[1], 16), Number.parseInt(match[2], 16), Number.parseInt(match[3], 16)];
}

/** Black or white, whichever has the higher WCAG contrast ratio against `background`. */
export function textColorOn(background: string): "#000000" | "#ffffff" {
  const [red, green, blue] = channels(background).map((value) => {
    const unit = value / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  const againstBlack = (luminance + 0.05) / 0.05;
  const againstWhite = 1.05 / (luminance + 0.05);
  return againstWhite > againstBlack ? "#ffffff" : "#000000";
}

function drawnPage(screen: Extract<DesktopSplashScreen, { kind: "drawn" }>, productName: string): string {
  const background: Themed<string> = screen.background;
  const text = screen.text === false ? undefined : screen.text;
  const reserved = MARGIN * 2 + (text === undefined ? 0 : GAP + LINE);
  const image = screen.image;
  const picture = !image
    ? ""
    : image !== "app-icon" && image.light !== image.dark
      ? `<picture><source media="(prefers-color-scheme: dark)" srcset="${IMAGE_FILES.dark}"><img src="${IMAGE_FILES.light}" alt=""></picture>`
      : `<img src="${IMAGE_FILES.light}" alt="">`;
  const style =
    `html,body{margin:0;height:100%;overflow:hidden}` +
    `body{box-sizing:border-box;padding:${MARGIN}px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:${GAP}px;` +
    `font:20px/${LINE}px system-ui,sans-serif;background:${background.light};color:${textColorOn(background.light)};cursor:default;user-select:none}` +
    `@media(prefers-color-scheme:dark){body{background:${background.dark};color:${textColorOn(background.dark)}}}` +
    `img{display:block;max-width:calc(100vw - ${MARGIN * 2}px);max-height:calc(100vh - ${reserved}px)}` +
    `.text{max-width:calc(100vw - ${MARGIN * 2}px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`;
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(productName)}</title><style>${style}</style></head>` +
    `<body>${picture}${text === undefined ? "" : `<div class="text">${escapeHtml(text)}</div>`}</body></html>`
  );
}
