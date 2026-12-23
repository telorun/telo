import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { FakeWebview, freePort, ofType, opened, requests, scratch, telo, until, useHarness, type Scratch } from "./__fixtures__/desktop-host/harness.js";

/**
 * `telo run --watch` as the desktop host (`kernel/specs/desktop-host.md` §5.10):
 * one host session across kernel generations, windows and tray icons kept and
 * adopted rather than closed and reopened, through the built CLI and the fake
 * helper. POSIX only.
 */

useHarness();

const MODULES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../modules");

interface Shape {
  identifier?: string;
  title?: string;
  /** Declares a second window. */
  extra?: boolean;
  /** The tray's menu, as written. */
  menu?: string;
  /** A target naming nothing: the load is refused. */
  broken?: boolean;
  /** A boot target that fails once the windows are open. */
  failing?: boolean;
  /** A started server on this port, which a reconcile restarts in place. */
  serving?: number;
}

function manifest(dir: string, shape: Shape): string {
  const desktop = path.relative(dir, path.join(MODULES, "desktop")).split(path.sep).join("/");
  const http = path.relative(dir, path.join(MODULES, "http-server")).split(path.sep).join("/");
  return `kind: Telo.Application
metadata: { name: WatchedDesktop, version: 1.0.0 }
lang: en
imports: { Desktop: ${desktop}, Http: ${http}${shape.failing ? `, Console: ${path.relative(dir, path.join(MODULES, "console")).split(path.sep).join("/")}` : ""} }
ports: { http: { env: WATCHED_DESKTOP_PORT, protocol: http } }
variables: { zero: { env: WATCHED_DESKTOP_ZERO, type: integer, default: 0 } }
needs:
  desktopHost:
    kind: Telo.DesktopHost
    parameters: { identifier: ${shape.identifier ?? "run.telo.tests.watched"}, productName: Watched, port: http, splashScreen: false }
targets:
${shape.serving ? "  - !ref served\n" : ""}  - !ref mainWindow
${shape.extra ? "  - !ref extraWindow\n" : ""}${shape.menu ? "  - !ref tray\n" : ""}${shape.broken ? "  - !ref nothing\n" : ""}${shape.failing ? '  - invoke: !ref Console.writeLine\n    inputs: { output: !interpolate "${{ 1 / variables.zero }}" }\n' : ""}---
kind: Desktop.Window
metadata: { name: mainWindow }
host: !ref desktopHost
title: ${shape.title ?? "One"}
onClose: hide
---
# Reads the port the host holds but is no target, so nothing claims the socket.
kind: Http.Server
metadata: { name: unclaimed }
listen: { port: !cel "ports.http" }
mounts: []
${shape.serving ? `---\nkind: Http.Server\nmetadata: { name: served }\nlisten: { port: ${shape.serving} }\nmounts: []\n` : ""}${shape.extra ? "---\nkind: Desktop.Window\nmetadata: { name: extraWindow }\nhost: !ref desktopHost\npath: /extra\ntitle: Extra\nonClose: hide\n" : ""}${
    shape.menu
      ? `---
kind: Desktop.TrayIcon
metadata: { name: tray }
host: !ref desktopHost
menu:
${shape.menu}
`
      : ""
  }`;
}

function watched(session: Scratch, shape: Shape, env: Record<string, string> = {}) {
  const dir = path.join(session.dir, "app");
  fs.mkdirSync(dir);
  const write = (next: Shape) => fs.writeFileSync(path.join(dir, "telo.yaml"), manifest(dir, next));
  write(shape);
  return { run: telo(dir, { ...session.env, ...env }, ["--watch"]), edit: write };
}

const named = (session: Scratch, type: string, name: string) =>
  ofType(session.log, type).filter((r) => (r.payload.window ?? r.payload.tray) === name);
const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));
const QUIT = "  - { type: item, label: Quit, action: { invoke: { kind: Desktop.Quit, host: !ref desktopHost } } }";

describe.skipIf(process.platform === "win32")("telo run --watch as the desktop host", () => {
  it("keeps a window across an edit, applying only the title that changed", async () => {
    const session = scratch();
    const { run, edit } = watched(session, { title: "One" });
    await opened(session.log, "mainWindow");
    edit({ title: "Two" });
    await until("the update", () => named(session, "Window.Update", "mainWindow").length > 0);
    await settle();
    expect(named(session, "Window.Update", "mainWindow").map((r) => r.payload)).toEqual([{ window: "mainWindow", title: "Two" }]);
    expect(named(session, "Window.Open", "mainWindow")).toHaveLength(1);
    expect(named(session, "Window.Close", "mainWindow")).toEqual([]);
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
  }, 180_000);

  it("closes a window the next generation no longer declares once that generation has started", async () => {
    const session = scratch();
    const { run, edit } = watched(session, { extra: true });
    await opened(session.log, "extraWindow");
    edit({});
    await until("the removed window's close", () => named(session, "Window.Close", "extraWindow").length > 0);
    expect(named(session, "Window.Close", "mainWindow")).toEqual([]);
    expect(named(session, "Window.Open", "mainWindow")).toHaveLength(1);
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
  }, 180_000);

  it("shows a refused generation in the startup window, leaves the kept window alone, and closes it on the next good one", async () => {
    const session = scratch();
    const { run, edit } = watched(session, {});
    await opened(session.log, "mainWindow");
    const before = requests(session.log).length;
    edit({ broken: true });
    const startup = await opened(session.log, "telo.startup");
    const init = ofType(session.log, "Helper.Init")[0].payload;
    const webview = new FakeWebview();
    await webview.load(startup.payload.url as string);
    const page = (await webview.load(`${init.hostOrigin}/startup`)).at(-1)!;
    expect(/data-view="([a-z-]+)"/.exec(page.body)?.[1]).toBe("refusal");
    expect(page.body).toContain("nothing");

    edit({});
    await until("the startup window's close", () => named(session, "Window.Close", "telo.startup").length > 0);
    // Nothing reached the kept window: no close, no reopen, no update.
    expect(requests(session.log).slice(before).filter((r) => r.payload.window === "mainWindow")).toEqual([]);
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
  }, 180_000);

  it("keeps an adopted window when its generation fails to boot, and shows the refusal", async () => {
    const session = scratch();
    const { run, edit } = watched(session, { title: "One" });
    await opened(session.log, "mainWindow");
    const before = requests(session.log).length;
    edit({ title: "One", failing: true });
    const startup = await opened(session.log, "telo.startup");
    const init = ofType(session.log, "Helper.Init")[0].payload;
    const webview = new FakeWebview();
    await webview.load(startup.payload.url as string);
    const page = (await webview.load(`${init.hostOrigin}/startup`)).at(-1)!;
    expect(/data-view="([a-z-]+)"/.exec(page.body)?.[1]).toBe("refusal");
    await settle();
    expect(requests(session.log).slice(before).filter((r) => r.type === "Window.Close")).toEqual([]);
    expect(named(session, "Window.Close", "telo.startup")).toEqual([]);
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
  }, 180_000);

  it("keeps the refusal up while a generation re-adopting the kept window has not started", async () => {
    const session = scratch();
    const { run, edit } = watched(session, { title: "One" });
    await opened(session.log, "mainWindow");
    edit({ title: "One", failing: true });
    await opened(session.log, "telo.startup");
    // A second save of the same text starts another generation, which adopts the window and fails again.
    await new Promise((resolve) => setTimeout(resolve, 400));
    edit({ title: "One", failing: true });
    await until("the second refusal", () => named(session, "Window.Navigate", "telo.startup").length > 0);
    await settle();
    expect(named(session, "Window.Close", "telo.startup")).toEqual([]);
    expect(named(session, "Window.Close", "mainWindow")).toEqual([]);
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
  }, 180_000);

  it("keeps a window its failed reconcile released for the kernel that replaces it", async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "0.0.0.0", resolve));
    const busy = (blocker.address() as net.AddressInfo).port;
    const port = await freePort();
    const session = scratch();
    try {
      const { run, edit } = watched(session, { title: "One", serving: port });
      await opened(session.log, "mainWindow");
      await until("the server", () => (run.stdout() + run.stderr()).includes("http.server.started"));
      edit({ title: "Two", serving: busy });
      await until("the failure", () => (run.stdout() + run.stderr()).includes("[watch] restarting: reconciliation failed"));
      await settle();
      expect(named(session, "Window.Close", "mainWindow")).toEqual([]);
      expect(named(session, "Window.Open", "mainWindow")).toHaveLength(1);
      run.child.kill("SIGTERM");
      expect(await run.exited).toBe(0);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  }, 180_000);

  it("restarts the host when the need's identifier changes", async () => {
    const session = scratch();
    const { run, edit } = watched(session, { identifier: "run.telo.tests.watched" });
    await opened(session.log, "mainWindow");
    edit({ identifier: "run.telo.tests.renamed" });
    await until("the second helper", () => ofType(session.log, "Helper.Init").length === 2);
    const order = requests(session.log)
      .filter((r) => r.type === "Helper.Init" || r.type === "Helper.Quit")
      .map((r) => (r.type === "Helper.Init" ? `init ${r.payload.identifier}` : "quit"));
    expect(order).toEqual(["init run.telo.tests.watched", "quit", "init run.telo.tests.renamed"]);
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
  }, 180_000);

  it("replaces a tray's menu in place, maps a later choice to the new menu, and ends with 0 on its Host.Quit", async () => {
    const session = scratch();
    const inject = path.join(session.dir, "inject.jsonl");
    const { run, edit } = watched(session, { menu: QUIT }, { FAKE_HELPER_INJECT: inject });
    await until("the tray", () => named(session, "Tray.Open", "tray").length > 0);
    edit({ menu: `  - { type: separator }\n${QUIT}` });
    await until("the tray's update", () => named(session, "Tray.Update", "tray").length > 0);
    expect(named(session, "Tray.Update", "tray")[0].payload).toEqual({
      tray: "tray",
      icon: path.join(MODULES, "desktop", "assets", "default-tray-icon.png"),
      monochrome: false,
      menu: [{ type: "separator" }, { type: "item", item: 1, label: "Quit", enabled: true }],
    });
    expect(named(session, "Tray.Open", "tray")).toHaveLength(1);
    // Index 1 is only in the new menu.
    await settle();
    fs.appendFileSync(inject, `${JSON.stringify({ type: "Tray.ItemChosen", payload: { tray: "tray", item: 1 } })}\n`);
    expect(await run.exited).toBe(0);
    expect(ofType(session.log, "Helper.Quit")).toHaveLength(1);
  }, 180_000);
});
