import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AdmissionRequest, HostResponse } from "../src/desktop/desktop-admission.js";
import type { DesktopSplashScreen } from "../src/desktop/desktop-host-need.js";
import { DesktopSplash, textColorOn } from "../src/desktop/desktop-splash.js";

/** The splash window's pages: what is drawn from the parameters, and the author's directory served confined. */

const POLICY =
  "default-src 'self'; script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:";

const request = (target: string, method = "GET"): AdmissionRequest => ({
  method,
  target,
  path: target,
  query: "",
  headers: new Map(),
  peer: "127.0.0.1:1",
});

const text = (response: HostResponse | undefined) => String(response?.body);
const header = (response: HostResponse | undefined, name: string) =>
  response?.headers?.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];

let directory: string;
let reports: string[];
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "telo-splash-"));
  reports = [];
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

const splashOf = (screen: Exclude<DesktopSplashScreen, false>, appIcon?: Uint8Array) =>
  new DesktopSplash({ screen, productName: "My <App>", ...(appIcon ? { appIcon } : {}), report: (message) => reports.push(message) });

describe("the drawn splash page", () => {
  const drawn = (extra: Partial<Extract<DesktopSplashScreen, { kind: "drawn" }>> = {}): Extract<DesktopSplashScreen, { kind: "drawn" }> => ({
    kind: "drawn",
    image: "app-icon",
    text: "Getting <ready>",
    background: { light: "#ffffff", dark: "#101010" },
    size: { width: 480, height: 320 },
    ...extra,
  });

  it("holds the escaped text, one image and the contrast-picked colour of each appearance, under the no-script policy", () => {
    const response = splashOf(drawn(), Buffer.from("png")).page(request("/splash/"));
    expect(response?.status).toBe(200);
    expect(header(response, "content-security-policy")).toBe(POLICY);
    const html = text(response);
    expect(html).toContain('<div class="text">Getting &#60;ready&#62;</div>');
    expect(html).toContain('<img src="image-light.png" alt="">');
    expect(html).not.toContain("<picture>");
    expect(html).not.toContain("<script");
    expect(html).toContain("background:#ffffff;color:#000000");
    expect(html).toContain("@media(prefers-color-scheme:dark){body{background:#101010;color:#ffffff}}");
  });

  it("offers a light and a dark image as a picture, and leaves out an image or a text that is false", () => {
    const themed = splashOf(drawn({ image: { light: "/a/light.png", dark: "/a/dark.png" } })).page(request("/splash/"));
    expect(text(themed)).toContain('<picture><source media="(prefers-color-scheme: dark)" srcset="image-dark.png"><img src="image-light.png" alt=""></picture>');
    const bare = text(splashOf(drawn({ image: false, text: false })).page(request("/splash/")));
    expect(bare).not.toContain("<img");
    expect(bare).not.toContain('class="text"');
  });

  it("serves the images: the helper's icon for app-icon, the declared files otherwise, each under the policy", () => {
    const icon = splashOf(drawn(), Buffer.from("telo-icon")).page(request("/splash/image-light.png"));
    expect([icon?.status, header(icon, "content-type"), text(icon), header(icon, "content-security-policy")]).toEqual([200, "image/png", "telo-icon", POLICY]);
    fs.writeFileSync(path.join(directory, "dark.png"), "dark-bytes");
    const themed = splashOf(drawn({ image: { light: path.join(directory, "missing.png"), dark: path.join(directory, "dark.png") } }));
    expect(text(themed.page(request("/splash/image-dark.png")))).toBe("dark-bytes");
    expect(themed.page(request("/splash/image-light.png"))?.status).toBe(404);
    expect(splashOf(drawn({ image: false })).page(request("/splash/image-light.png"))?.status).toBe(404);
  });

  it("picks black or white by WCAG contrast", () => {
    expect([textColorOn("#ffffff"), textColorOn("#000000"), textColorOn("#202020"), textColorOn("#777777"), textColorOn("#0088cc")]).toEqual([
      "#000000",
      "#ffffff",
      "#ffffff",
      "#000000",
      "#000000",
    ]);
    expect(() => textColorOn("white")).toThrow(/#rrggbb/);
  });
});

describe("the author's splash page", () => {
  const served = () => {
    const page = path.join(directory, "page");
    fs.mkdirSync(path.join(page, "sub"), { recursive: true });
    fs.writeFileSync(path.join(page, "index.html"), "<script>alert(1)</script>");
    fs.writeFileSync(path.join(page, "style.css"), "body{}");
    fs.writeFileSync(path.join(page, "a b.txt"), "spaced");
    fs.writeFileSync(path.join(page, "sub", "inner.txt"), "inner");
    fs.writeFileSync(path.join(directory, "secret.txt"), "secret");
    fs.symlinkSync(path.join(directory, "secret.txt"), path.join(page, "link.txt"));
    fs.symlinkSync(directory, path.join(page, "up"));
    fs.symlinkSync(path.join(page, "sub", "inner.txt"), path.join(page, "inside.txt"));
    return splashOf({ kind: "page", page, size: { width: 400, height: 300 } });
  };

  it("serves index.html and the files beside it, every answer carrying the no-script policy", () => {
    const splash = served();
    const index = splash.page(request("/splash/"));
    expect([index?.status, header(index, "content-type"), text(index)]).toEqual([200, "text/html; charset=utf-8", "<script>alert(1)</script>"]);
    for (const response of [index, splash.page(request("/splash/style.css")), splash.page(request("/splash/missing")), splash.page(request("/splash/sub/inner.txt"))]) {
      expect(header(response, "content-security-policy")).toBe(POLICY);
    }
    expect(header(splash.page(request("/splash/style.css")), "content-type")).toBe("text/css; charset=utf-8");
    expect(text(splash.page(request("/splash/a%20b.txt")))).toBe("spaced");
    expect(text(splash.page(request("/splash/inside.txt")))).toBe("inner");
    expect(splash.page(request("/splash/missing"))?.status).toBe(404);
    expect(splash.page(request("/other"))).toBeUndefined();
  });

  it("is confined to the directory: no traversal, no link out of it", () => {
    const splash = served();
    for (const target of [
      "/splash/../secret.txt",
      "/splash/%2e%2e/secret.txt",
      "/splash/sub/../../secret.txt",
      "/splash/sub/%2E%2E/%2E%2E/secret.txt",
      "/splash/..%2fsecret.txt",
      "/splash/%5c..%5csecret.txt",
      "/splash/a%00.txt",
      "/splash/%zz",
      "/splash/link.txt",
      "/splash/up/secret.txt",
      "/splash/sub",
    ]) {
      const response = splash.page(request(target));
      expect([target, response?.status, text(response)]).toEqual([target, 404, "undefined"]);
    }
  });

  it("is not found once startup ended, and takes no method but GET and HEAD", () => {
    const splash = served();
    expect(splash.page(request("/splash/", "POST"))?.status).toBe(404);
    expect(splash.page(request("/splash/", "HEAD"))?.status).toBe(200);
    splash.end();
    expect(splash.page(request("/splash/"))?.status).toBe(404);
    expect(splash.page(request("/splash/style.css"))?.status).toBe(404);
  });
});
