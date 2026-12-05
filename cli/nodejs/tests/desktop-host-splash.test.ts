import * as path from "node:path";
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";

import { exchange, FakeWebview, fixture, get, ofType, opened, portOf, requests, scratch, telo, until, useHarness } from "./__fixtures__/desktop-host/harness.js";

/**
 * The splash window through the built CLI with the fake helper and a fake webview:
 * how it opens, when it is shown, what it loads from the host origin, and when it
 * is gone. POSIX only.
 */

useHarness();

const SPLASH = "telo.splash";
const POLICY =
  "default-src 'self'; script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:";

const inject = (file: string, type: string, payload: unknown) => fs.appendFileSync(file, `${JSON.stringify({ type, payload })}\n`);
const windowsOpened = (log: string) => ofType(log, "Window.Open").map((r) => r.payload.window);

async function splashPage(manifest: string) {
  const session = scratch();
  const injected = path.join(session.dir, "inject.jsonl");
  const run = telo(manifest, { ...session.env, FAKE_HELPER_INJECT: injected });
  const open = await opened(session.log, SPLASH);
  const origins = { host: ofType(session.log, "Helper.Init")[0].payload.hostOrigin as string };
  const webview = new FakeWebview();
  return { session, injected, run, open, origins, webview, admission: await webview.load(open.payload.url as string) };
}

describe.skipIf(process.platform === "win32")("the splash window", () => {
  it("opens borderless, centred, fixed and hidden at the declared size, and is shown when its page has loaded", async () => {
    const splash = await splashPage(fixture("splash-drawn"));
    expect(splash.open.payload).toEqual({
      window: SPLASH,
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/admit\?code=/),
      title: "Splash <Drawn>",
      size: { width: 400, height: 260 },
      resizable: false,
      visible: false,
      remember: false,
      decorated: false,
      centered: true,
      onClose: "hide",
    });
    expect(requests(splash.session.log).find((r) => r.type === "Window.Open")!.payload.window).toBe(SPLASH);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ofType(splash.session.log, "Window.Show")).toEqual([]);
    inject(splash.injected, "Window.Loaded", { window: SPLASH });
    await until("the splash shown", () => ofType(splash.session.log, "Window.Show").some((r) => r.payload.window === SPLASH));
    splash.run.child.kill("SIGTERM");
    await splash.run.exited;
  }, 120_000);

  it("loads the page the host draws from the parameters, and its images, from the host origin", async () => {
    const splash = await splashPage(fixture("splash-drawn"));
    expect(splash.admission.map((hop) => [hop.status, hop.url])).toEqual([
      [303, splash.open.payload.url],
      [200, `${splash.origins.host}/splash/`],
    ]);
    const page = splash.admission[1];
    expect(page.headers["content-security-policy"]).toBe(POLICY);
    expect(page.body).toContain("Getting ready");
    expect(page.body).toContain('srcset="image-dark.png"');
    expect(page.body).toContain("background:#ffffff;color:#000000");
    expect(page.body).toContain("background:#101010;color:#ffffff");
    expect(page.body).toContain("<title>Splash &#60;Drawn&#62;</title>");
    for (const image of ["image-light.png", "image-dark.png"]) {
      const [hop] = await splash.webview.load(`${splash.origins.host}/splash/${image}`);
      expect([hop.status, hop.headers["content-type"], hop.headers["content-security-policy"]]).toEqual([200, "image/png", POLICY]);
    }
    splash.run.child.kill("SIGTERM");
    await splash.run.exited;
  }, 120_000);

  it("serves the author's page under /splash/, blocks its script by policy, and refuses what leaves the directory", async () => {
    const splash = await splashPage(fixture("splash-page"));
    expect(splash.open.payload).toMatchObject({ size: { width: 360, height: 240 }, decorated: false, centered: true, visible: false });
    const page = splash.admission[1];
    expect(page.status).toBe(200);
    expect(page.body).toContain("<script>");
    expect(page.headers["content-security-policy"]).toBe(POLICY);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    const [style] = await splash.webview.load(`${splash.origins.host}/splash/style.css`);
    expect([style.status, style.headers["content-type"], style.body]).toEqual([200, "text/css; charset=utf-8", "body{background:#223344;color:#fff}\n"]);

    // Raw requests, since a URL parser would resolve the dots before they were sent.
    const cookie = String(splash.admission[0].headers["set-cookie"]![0]).split(";")[0];
    const host = new URL(splash.origins.host).host;
    for (const target of ["/splash/../secret.txt", "/splash/%2e%2e/secret.txt", "/splash/..%2fsecret.txt"]) {
      const answer = await exchange(portOf(splash.origins.host), get(target, [`Host: ${host}`, `Cookie: ${cookie}`]));
      expect([target, answer.split("\r\n")[0]]).toEqual([target, "HTTP/1.1 404 Not Found"]);
      expect(answer).not.toContain("outside the page directory");
    }
    splash.run.child.kill("SIGTERM");
    await splash.run.exited;
  }, 120_000);

  it("is not opened at all when the need declares splashScreen: false", async () => {
    const session = scratch();
    const run = telo(fixture("splash-off"), session.env);
    await opened(session.log, "hiddenWindow");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(windowsOpened(session.log)).toEqual(["hiddenWindow"]);
    run.child.kill("SIGTERM");
    await run.exited;
  }, 120_000);

  it("is closed after the application's first visible window, and its pages are 404 once startup ended", async () => {
    const session = scratch();
    const run = telo(fixture("app"), session.env);
    const main = await opened(session.log, "mainWindow");
    const webview = new FakeWebview();
    await webview.load(main.payload.url as string);
    const { hostOrigin } = ofType(session.log, "Helper.Init")[0].payload;
    await until("the splash gone", async () => (await webview.load(`${hostOrigin}/splash/`)).at(-1)!.status === 404);
    expect(windowsOpened(session.log)).toEqual([SPLASH, "mainWindow", "settingsWindow"]);
    expect(ofType(session.log, "Window.Close").map((r) => r.payload.window)).toEqual([SPLASH]);
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
  }, 120_000);
});
