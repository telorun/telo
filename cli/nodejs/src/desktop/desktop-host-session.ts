import { HostListeners, type KernelOptions, type UnavailableContext, type UnavailableResponse } from "@telorun/kernel";
import type { Logger } from "@telorun/sdk";
import type { InputPrompter } from "../application-input-prompt.js";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { DesktopAdmission, type AdmissionRequest, type HostAnswer } from "./desktop-admission.js";
import { desktopAppDirectory, suppliedDesktopStateDirectory } from "./desktop-app-directory.js";
import { assertDesktopAvailable } from "./desktop-availability.js";
import {
  ControlRefusal,
  openControlChannel,
  type ControlChannel,
  type ControlConnection,
  type ControlHandler,
  type ControlRequest,
  type TrayOpenRequest,
  type WindowOpenRequest,
} from "./desktop-control-channel.js";
import { DesktopHelper, DesktopHelperGone, DesktopHelperRequestError } from "./desktop-helper-client.js";
import type { HelperExit } from "./desktop-helper-client.js";
import type { Size, WindowUpdate } from "./desktop-helper-messages.js";
import { detectCheckout, locateHelper } from "./desktop-helper-location.js";
import type { DesktopHostNeed } from "./desktop-host-need.js";
import { DesktopHostOrigin } from "./desktop-host-origin.js";
import { DesktopHostUnavailable } from "./desktop-host-unavailable.js";
import { bindHostOrigin, bindOrigin, type BoundOrigin } from "./desktop-origin.js";
import { SigninReturn } from "./desktop-signin-return.js";
import { DesktopSplash, SPLASH_PATH } from "./desktop-splash.js";
import { DesktopStartupFlow } from "./desktop-startup-flow.js";
import { STARTUP_PATH } from "./desktop-startup-pages.js";
import { acquireInstanceLock, alreadyRunningLine, type HeldInstanceLock } from "./single-instance-lock.js";

/**
 * `telo run` as the desktop host (`kernel/specs/desktop-host.md` §5): the
 * single-instance lock, the app's origin and its admission, the host's own origin
 * serving every page the host shows a window, the helper that owns
 * the native windows and tray icons, and the host end of `desktop_host-1` the
 * application's `Desktop.*` resources talk to. Everything is set up before the
 * kernel is built; {@link DesktopHostSession.kernelOptions} is what the kernel
 * is handed. Under `telo run --watch` one session serves every kernel generation
 * (§5.10): what a replaced generation held is kept for the next to adopt.
 */

const SUPPLIER = "the desktop host";
const UNKNOWN_ENTRY = "ERR_DESKTOP_HOST_UNKNOWN_ENTRY";
const REQUEST_FAILED = "ERR_DESKTOP_HOST_REQUEST_FAILED";
/** The host's own windows: the borderless splash, and the decorated one holding the inputs form and the boot refusal. */
const SPLASH_WINDOW = "telo.splash";
const STARTUP_WINDOW = "telo.startup";
const STARTUP_SIZE = { width: 520, height: 420 };

/** What distinguishes a window the host opens for itself: its page is on the host origin and it is not the application's. */
interface HostWindowStyle {
  decorated: boolean;
  centered: boolean;
  /** Opened hidden and shown once its page has loaded. */
  showWhenLoaded?: boolean;
}

export interface DesktopHostOptions {
  need: DesktopHostNeed;
  /** What this start runs — the manifest or the packaged executable — told to a second start. */
  source: string;
  /** The CLI's version, which the helper must report. */
  version: string;
  /** The helper a packaged app carries, used when nothing in the environment names one. */
  packagedHelperPath?: string;
  /** The environment the host reads its own values from. */
  env: NodeJS.ProcessEnv;
  /** The environment the helper is started with. */
  helperEnv: NodeJS.ProcessEnv;
  /** Opens an http(s) URL in the system browser. */
  openExternal: (url: string) => void;
  /** Asked before a connection that is not admitted is refused. */
  unadmittedRequest?: (request: AdmissionRequest) => HostAnswer | undefined;
  /** The `503` body of a connection no server can take. */
  unavailablePage?: (context: UnavailableContext) => UnavailableResponse;
  /** `telo run --watch`: the session outlives each kernel generation, and closing the startup window never stops it. */
  watch?: boolean;
}

export type DesktopHostStart =
  | { kind: "hosting"; host: DesktopHostSession }
  /** Another start holds the lock: its windows are shown, and this start prints `line` and exits 0. */
  | { kind: "running"; line: string };

/** A navigation a window sent to the system browser. */
export interface ExternalNavigation {
  /** The helper's name of the window it left. */
  window: string;
  url: string;
}

interface HeldWindow {
  name: string;
  /** The connection of the resource that opened it; none for a window the host opened. */
  owner?: ControlConnection;
  declaredVisible: boolean;
  visible: boolean;
  /** One of the host's own windows (splash, startup): never counted toward what is visible or shown again. */
  host?: boolean;
  /** Shown when `Window.Loaded` arrives. */
  showWhenLoaded?: boolean;
  order: number;
  /** What the application last opened or adopted it with; none for the host's own windows. */
  declaration?: WindowOpenRequest;
}

interface HeldTray {
  name: string;
  owner: ControlConnection;
  declaration: TrayOpenRequest;
}

export async function startDesktopHost(options: DesktopHostOptions): Promise<DesktopHostStart> {
  await assertDesktopAvailable({ env: options.env });
  const { need } = options;
  const appDirectory = desktopAppDirectory(need.identifier, { env: options.env });
  if (!appDirectory) {
    throw new DesktopHostUnavailable(
      process.platform === "win32"
        ? "LOCALAPPDATA is not set, so there is no per-user directory for the application"
        : "HOME is not set, so there is no per-user directory for the application",
    );
  }
  const session = new DesktopHostSession(options);
  const lock = await acquireInstanceLock({
    identifier: need.identifier,
    appDirectory,
    source: options.source,
    onShowWindows: () => session.showStartWindows(),
    env: options.env,
    onError: (err) => session.reportLockError(err),
  });
  if (!lock.acquired) return { kind: "running", line: alreadyRunningLine(lock, need.productName) };
  try {
    await session.setUp(lock);
  } catch (err) {
    await session.close();
    throw err;
  }
  return { kind: "hosting", host: session };
}

export class DesktopHostSession implements ControlHandler {
  private lock?: HeldInstanceLock;
  private origin?: BoundOrigin;
  private hostOrigin?: BoundOrigin;
  private hostPages?: DesktopHostOrigin;
  private helper?: DesktopHelper;
  private channel?: ControlChannel;
  private admission?: DesktopAdmission;
  private signin?: SigninReturn;
  private listeners?: HostListeners;
  private readonly secret = randomBytes(32).toString("base64url");
  private readonly windows = new Map<string, HeldWindow>();
  private readonly trays = new Map<string, HeldTray>();
  private readonly connections = new Set<ControlConnection>();
  /** The connections of a generation cancelled to replace it: their closes and their end keep what they opened. */
  private readonly replaced = new WeakSet<ControlConnection>();
  /** A reconcile of the running kernel is under way: what it closes of the windows and tray icons it rebuilds is kept for the opens that follow it. */
  private reconciling = false;
  private readonly released = new Set<string>();
  private readonly releasedTrays = new Set<string>();
  /** The first kernel generation of this session has started: the splash is not shown again. */
  private firstStarted = false;
  /** Whether the current generation reached `Kernel.Started`; a later one closes `telo.startup` only then (§5.10). */
  private generationStarted = false;
  private nextOrder = 0;
  private hostWindows = 0;
  /** Some window or tray icon has been open: from then on, none left open is a reason to stop. */
  private everShown = false;
  private quitAsked = false;
  private closing?: Promise<void>;
  private stopping = false;
  private stopListener?: () => void;
  private logger?: Logger;
  private readonly pendingLog: Array<(logger: Logger) => void> = [];
  private readonly flow: DesktopStartupFlow;
  private interrupted = false;
  private refusalWaiters: Array<() => void> = [];
  private splash?: DesktopSplash;
  /** The user closed the startup window: a refusal is not shown again. */
  private startupDismissed = false;
  /** A form was answered and the kernel has not yet accepted the answers. */
  private answersAwaitAcceptance = false;
  private readonly navigationListeners: Array<(navigation: ExternalNavigation) => void> = [];
  /** The host's own exit status: 1 when the helper ended unasked. */
  exitCode = 0;

  constructor(private readonly options: DesktopHostOptions) {
    this.flow = new DesktopStartupFlow(options.need.productName);
  }

  /**
   * The prompter the load asks its missing inputs through: the splash makes way
   * for the startup window holding the form, and once answered the splash is
   * shown again.
   */
  inputPrompter(): InputPrompter {
    const prompter = this.flow.prompter();
    return {
      ...prompter,
      askAll: async (inputs) => {
        const asked = prompter.askAll!(inputs);
        try {
          await this.showStartupWindow();
        } catch (err) {
          this.flow.declineAsk();
          await asked;
          throw err;
        }
        const answers = await asked;
        // The form's window stays until the kernel accepts the answers: a refused one is asked again in it.
        this.answersAwaitAcceptance = answers !== undefined;
        return answers;
      },
    };
  }

  /** The kernel accepted the answers of the form: its window makes way for the splash again. */
  async inputsAccepted(): Promise<void> {
    if (!this.answersAwaitAcceptance) return;
    this.answersAwaitAcceptance = false;
    await this.closeHostWindow(STARTUP_WINDOW);
    await this.openSplash();
  }

  /**
   * Startup ended: the host's windows close if the application's own windows have
   * not already replaced them, and so does every window and tray icon a replaced
   * generation kept that this one did not adopt.
   */
  startupCompleted(): void {
    this.firstStarted = true;
    this.generationStarted = true;
    this.answersAwaitAcceptance = false;
    this.flow.complete();
    this.splash?.end();
    void this.closeUnclaimed();
    void this.closeHostWindows();
  }

  /**
   * `telo run --watch` replaces the running generation, or starts another after
   * one that ended: what the open connections hold is kept for the next to adopt,
   * and the startup window's state is a new startup's.
   */
  replaceGeneration(): void {
    this.keepOpen();
    this.generationStarted = false;
    this.flow.restart();
    this.startupDismissed = false;
  }

  /** A reconcile begins: the window or tray icon a resource closes while it is rebuilt is adopted by the one rebuilt, not closed and opened again. */
  beginReconcile(): void {
    this.reconciling = true;
  }

  /** The reconcile is done: what it closed and nothing opened again goes. */
  async endReconcile(): Promise<void> {
    this.reconciling = false;
    const windows = [...this.released];
    const trays = [...this.releasedTrays];
    this.released.clear();
    this.releasedTrays.clear();
    // A reconcile that failed marked its generation replaced: what it released stays for the next to adopt.
    for (const name of windows) {
      if (this.kept(this.windows.get(name)?.owner)) continue;
      await this.closeWindow(name);
    }
    for (const name of trays) {
      if (this.kept(this.trays.get(name)?.owner)) continue;
      if (!this.trays.delete(name)) continue;
      await this.call(() => goneWithTheHelper(this.helper!.closeTray(name)));
    }
  }

  /**
   * A generation is going down on its own (a failed boot's teardown): what its
   * connections hold is kept, and the startup window — the refusal — is left as is.
   */
  keepOpen(): void {
    for (const connection of this.connections) this.replaced.add(connection);
  }

  /** The need as this generation reads it; its parameters the session is keyed by are unchanged. */
  get need(): DesktopHostNeed {
    return this.options.need;
  }

  useNeed(need: DesktopHostNeed): void {
    this.options.need = need;
  }

  /** SIGINT / SIGTERM: a form that waits is declined, and a refusal is not waited for. */
  interrupt(): void {
    this.interrupted = true;
    this.flow.declineAsk();
    this.releaseRefusalWaiters();
  }

  /**
   * Startup failed: the startup window shows the diagnostics and this resolves
   * when the user closes it, the helper ends or the host is asked to stop — at
   * once when there is no window to read them in, and under `--watch`, where the
   * next generation replaces it.
   */
  async showRefusal(diagnostics: string): Promise<void> {
    if (this.stopping || this.interrupted || this.flow.ended || this.startupDismissed) return;
    this.flow.fail(diagnostics);
    try {
      await this.showStartupWindow();
    } catch (err) {
      this.log((logger) => logger.error(`Desktop host: the boot refusal could not be shown in a window: ${(err as Error).message}`));
      return;
    }
    if (this.startupDismissed || this.options.watch) return;
    await new Promise<void>((resolve) => this.refusalWaiters.push(resolve));
  }

  /** An edit the running kernel refused: its diagnostics are shown, and the next one it takes ends them (`startupCompleted`). */
  showReconcileRefusal(diagnostics: string): Promise<void> {
    this.flow.restart();
    this.startupDismissed = false;
    return this.showRefusal(diagnostics);
  }

  /** What the kernel is constructed with: the origin socket, the port and the need supplied by name, and the secrets to redact. */
  kernelOptions(): Pick<KernelOptions, "listeners" | "inputs" | "redactedValues"> {
    const { need } = this.options;
    return {
      listeners: this.listeners!,
      redactedValues: [this.channel!.token, this.secret],
      inputs: {
        ports: { [need.portKey]: this.origin!.port },
        needs: { [need.name]: { endpoint: this.channel!.endpoint, token: this.channel!.token } },
        suppliedBy: SUPPLIER,
      },
    };
  }

  /** The window's origin, `http://127.0.0.1:<port>`. */
  get originUrl(): string {
    return this.origin!.origin;
  }

  /** Where the host's records go once a kernel exists; what came before is replayed. */
  reportLockError(err: Error): void {
    this.log((logger) => logger.error(`Desktop host: the single-instance socket failed: ${err.message}`));
  }

  attachLogger(logger: Logger): void {
    this.logger = logger;
    for (const write of this.pendingLog.splice(0)) write(logger);
  }

  /** The kernel whose logger this was is gone (`--watch`): records wait for the next one. */
  detachLogger(): void {
    this.logger = undefined;
  }

  /** Writes the records still waiting for a kernel through `logger`. */
  drainLog(logger: Logger): void {
    for (const write of this.pendingLog.splice(0)) write(logger);
  }

  /** Called once for the host's graceful stop (`Host.Quit`, an OS quit, the last window gone). */
  onStop(listener: () => void): void {
    this.stopListener = listener;
    if (this.stopping) listener();
  }

  /** Each navigation a window sends to the system browser; the external sign-in return is armed from here. */
  onExternalNavigation(listener: (navigation: ExternalNavigation) => void): void {
    this.navigationListeners.push(listener);
  }

  async setUp(lock: HeldInstanceLock): Promise<void> {
    this.lock = lock;
    const { need } = this.options;
    this.origin = await bindOrigin(lock, {
      ...(need.declaredPort !== undefined ? { declaredPort: need.declaredPort } : {}),
      warn: (warning) => this.log((logger) => logger.warn(warning.message, undefined, { eventName: warning.code })),
    });
    this.hostOrigin = await bindHostOrigin();
    this.signin = new SigninReturn({
      origin: this.origin.origin,
      hostOrigin: this.hostOrigin.origin,
      callbackPaths: need.callbackPaths,
      productName: need.productName,
      focus: (window) => this.helper!.focusWindow(window),
      navigate: (window, url) => this.helper!.navigateWindow(window, url),
      report: (event) =>
        this.log((logger) =>
          event === "used"
            ? logger.info("Desktop host: an external sign-in returned and is replayed in its window", undefined, {
                eventName: "desktop.signin.return_used",
              })
            : logger.error(`Desktop host: the sign-in return could not be replayed in its window: ${event.failed.message}`),
        ),
    });
    this.listeners = new HostListeners({
      ports: [{ port: this.origin.port, address: "127.0.0.1" }],
      unavailable: (context) => (this.options.unavailablePage ?? ((c) => this.flow.unavailable(c)))(context),
    });
    this.admission = new DesktopAdmission(this.origin.server, {
      port: this.origin.port,
      origin: this.origin.origin,
      hostOrigin: this.hostOrigin.origin,
      listeners: this.listeners,
      secret: this.secret,
      unadmittedRequest: (request) => this.signin!.unadmitted(request) ?? this.options.unadmittedRequest?.(request),
    });
    this.hostPages = new DesktopHostOrigin(this.hostOrigin.server, {
      port: this.hostOrigin.port,
      origin: this.hostOrigin.origin,
      secret: this.secret,
      page: (request) => this.splash?.page(request) ?? this.flow.page(request) ?? this.signin!.page(request),
    });

    const webviewDirectory = path.join(lock.directory, "webview");
    fs.mkdirSync(webviewDirectory, { recursive: true, mode: 0o700 });
    const command = await locateHelper({
      env: this.options.env,
      packagedHelperPath: this.options.packagedHelperPath,
      checkout: detectCheckout(),
      version: this.options.version,
      report: (message) => this.log((logger) => logger.info(message)),
    });
    const helper = new DesktopHelper({
      command,
      version: this.options.version,
      env: this.options.helperEnv,
      init: {
        identifier: need.identifier,
        productName: need.productName,
        origin: this.origin.origin,
        hostOrigin: this.hostOrigin.origin,
        webviewDirectory,
        // A supplied directory is a store of its own on macOS too, apart from the installed app's.
        ...(suppliedDesktopStateDirectory(this.options.env) ? { dataStoreName: lock.directory } : {}),
        showInDock: need.showInDock,
        ...(need.icon ? { icon: need.icon } : {}),
        windowStateFile: path.join(lock.directory, "window-state.json"),
      },
      log: (line) => this.log((logger) => logger.debug(line)),
    });
    this.helper = helper;
    helper.on("windowClosed", ({ window }) => this.windowClosedByUser(window));
    helper.on("windowHidden", ({ window }) => this.windowHiddenByUser(window));
    helper.on("windowLoaded", ({ window }) => void this.windowLoaded(window));
    helper.on("trayItemChosen", ({ tray, item }) => this.liveTrayOwner(tray)?.notify("Tray.ItemChosen", { tray, item }));
    helper.on("trayClicked", ({ tray }) => this.liveTrayOwner(tray)?.notify("Tray.Clicked", { tray }));
    helper.on("windowOpenRequested", ({ fromWindow, url }) => void this.openRequested(fromWindow, url));
    helper.on("navigationExternal", (navigation) => this.navigateExternally(navigation));
    helper.on("reopened", () => void this.showStartWindows());
    helper.on("warned", ({ message }) => this.log((logger) => logger.warn(`Desktop host: ${message}`)));
    helper.on("quitRequested", () => {
      this.quitAsked = true;
      this.stop();
    });
    helper.on("exited", (exit) => this.helperExited(exit));
    await helper.start();
    this.channel = await openControlChannel(this, { env: this.options.env });
    const screen = need.splashScreen;
    if (screen) {
      this.splash = new DesktopSplash({
        screen,
        productName: need.productName,
        // The Telo icon lives in the helper, the one place that carries it.
        ...(screen.kind === "drawn" && screen.image === "app-icon" ? { appIcon: await helper.icon() } : {}),
        report: (message) => this.log((logger) => logger.error(`Desktop host: ${message}`)),
      });
    }
    await this.openSplash();
  }

  /**
   * A second start, or a click on the macOS Dock icon: shows again every window
   * the start showed — those the application opened declared `visible: true`,
   * and those declared `visible: false` when no tray icon is open to reach
   * them — and focuses the first of them opened. A window outside that set (one
   * a tray item showed and the user hid again, while the tray is open) is left
   * as it is.
   */
  async showStartWindows(): Promise<void> {
    const helper = this.helper;
    if (!helper) return;
    const trayStandsIn = this.trays.size > 0;
    const shown = [...this.windows.values()]
      .filter((window) => window.owner && (window.declaredVisible || !trayStandsIn))
      .sort((a, b) => a.order - b.order);
    try {
      for (const window of shown) {
        await helper.showWindow(window.name);
        window.visible = true;
      }
      if (shown.length > 0) await helper.focusWindow(shown[0].name);
    } catch (err) {
      this.log((logger) => logger.error(`Desktop host: the windows could not be shown again: ${(err as Error).message}`));
    }
  }

  async handle(connection: ControlConnection, request: ControlRequest): Promise<unknown> {
    switch (request.type) {
      case "Host.Quit":
        // After the response is written: the module asked for this end.
        setImmediate(() => this.stop());
        return {};
      case "Window.Open":
        await this.openWindow(request.payload, connection);
        return {};
      case "Window.Show": {
        const window = this.windows.get(request.payload.window);
        if (!window?.owner) throw new ControlRefusal(UNKNOWN_ENTRY, `no window '${request.payload.window}' is open`);
        await this.call(() => this.helper!.showWindow(window.name));
        window.visible = true;
        return {};
      }
      case "Window.Close":
        // A replaced generation's close keeps the window for the next one, a reconcile's for the one it rebuilds.
        if (this.reconciling && !this.replaced.has(connection)) this.released.add(request.payload.window);
        else if (!this.replaced.has(connection)) await this.closeWindow(request.payload.window);
        return {};
      case "Tray.Open":
        return this.openTray(request.payload, connection);
      case "Tray.Close": {
        if (this.replaced.has(connection)) return {};
        if (this.reconciling) {
          this.releasedTrays.add(request.payload.tray);
          return {};
        }
        const tray = this.trays.get(request.payload.tray);
        if (tray) {
          this.trays.delete(tray.name);
          await this.call(() => goneWithTheHelper(this.helper!.closeTray(tray.name)));
        }
        return {};
      }
    }
  }

  connected(connection: ControlConnection): void {
    this.connections.add(connection);
  }

  ended(connection: ControlConnection): void {
    this.connections.delete(connection);
    // A replaced generation's end keeps its windows and tray icons for the next one.
    if (this.replaced.has(connection)) return;
    // A rebuilt resource's connection ends before the one that replaces it opens: what it held waits for that.
    if (this.reconciling) {
      for (const window of this.windows.values()) if (window.owner === connection) this.released.add(window.name);
      for (const tray of this.trays.values()) if (tray.owner === connection) this.releasedTrays.add(tray.name);
      return;
    }
    // What a connection held stops holding the application: its windows and tray icons go with it.
    for (const window of [...this.windows.values()]) {
      if (window.owner !== connection) continue;
      void this.closeWindow(window.name).catch((err) =>
        this.log((logger) =>
          logger.error(`Desktop host: closing window '${window.name}' after its connection ended failed: ${(err as Error).message}`),
        ),
      );
    }
    for (const tray of [...this.trays.values()]) {
      if (tray.owner !== connection) continue;
      this.trays.delete(tray.name);
      void this.helper?.closeTray(tray.name).catch((err) =>
        this.log((logger) =>
          logger.error(`Desktop host: closing tray icon '${tray.name}' after its connection ended failed: ${(err as Error).message}`),
        ),
      );
    }
  }

  violated(reason: string): void {
    this.log((logger) =>
      logger.warn(`Desktop host: a control connection sent a frame desktop_host-1 refuses, and was closed: ${reason}`),
    );
  }

  /** The host's graceful stop, the same as SIGTERM's. */
  stop(): void {
    this.releaseRefusalWaiters();
    if (this.stopping) return;
    this.stopping = true;
    this.stopListener?.();
  }

  /** Closes every window and tray icon (the helper quits), the control channel and both origins, and releases the lock. */
  close(): Promise<void> {
    this.releaseRefusalWaiters();
    this.closing ??= (async () => {
      try {
        await this.helper?.quit();
      } catch (err) {
        this.log((logger) => logger.error(`Desktop host: the helper did not quit: ${(err as Error).message}`));
      }
      await this.channel?.close();
      for (const bound of [this.origin, this.hostOrigin]) {
        await new Promise<void>((resolve) => (bound ? bound.server.close(() => resolve()) : resolve()));
      }
      await this.lock?.release();
    })();
    return this.closing;
  }

  /** Removes the lock socket and the control socket at once, for a process that is exiting. */
  removeNow(): void {
    void this.lock?.release();
    this.channel?.removeNow();
  }

  /** The splash, borderless and centred, shown once its page has loaded; none when the need declares none. */
  private async openSplash(): Promise<void> {
    const { need } = this.options;
    if (!this.splash || this.firstStarted || this.stopping || this.flow.ended || this.windows.has(SPLASH_WINDOW)) return;
    const { size } = need.splashScreen as Exclude<typeof need.splashScreen, false>;
    await this.openWindow(
      { window: SPLASH_WINDOW, path: SPLASH_PATH, title: need.productName, size, resizable: false, visible: false, onClose: "hide" },
      undefined,
      { decorated: false, centered: true, showWhenLoaded: true },
    );
  }

  /** The window holding the inputs form and the boot refusal; the splash makes way for it. */
  private async showStartupWindow(): Promise<void> {
    await this.closeHostWindow(SPLASH_WINDOW);
    if (this.windows.has(STARTUP_WINDOW)) {
      // Under `--watch` it may still show an earlier generation's state.
      await this.call(() => this.helper!.navigateWindow(STARTUP_WINDOW, `${this.hostOrigin!.origin}${STARTUP_PATH}`));
      return;
    }
    await this.openWindow(
      {
        window: STARTUP_WINDOW,
        path: STARTUP_PATH,
        title: this.options.need.productName,
        size: STARTUP_SIZE,
        resizable: true,
        visible: true,
        onClose: "close",
      },
      undefined,
      { decorated: true, centered: true },
    );
  }

  /**
   * Closes both host windows; nothing flickers because the application's own window is shown first.
   * `telo.startup` stays while it shows a refusal, and under `--watch` until the generation has started.
   */
  private async closeHostWindows(): Promise<void> {
    await this.closeHostWindow(SPLASH_WINDOW);
    if (this.flow.failed || (this.firstStarted && !this.generationStarted)) return;
    await this.closeHostWindow(STARTUP_WINDOW);
  }

  private async closeHostWindow(name: string): Promise<void> {
    if (!this.windows.has(name)) return;
    try {
      await this.closeWindow(name);
    } catch (err) {
      this.log((logger) => logger.error(`Desktop host: the window '${name}' could not be closed: ${(err as Error).message}`));
    }
  }

  /** A window opened hidden is shown once its first page has loaded: no blank frame. */
  private async windowLoaded(name: string): Promise<void> {
    const window = this.windows.get(name);
    if (!window?.showWhenLoaded || window.visible) return;
    window.visible = true;
    try {
      await this.helper!.showWindow(name);
    } catch (err) {
      // The window closed in the meantime is not an error.
      if (this.windows.has(name)) {
        this.log((logger) => logger.error(`Desktop host: the window '${name}' could not be shown: ${(err as Error).message}`));
      }
    }
  }

  private async openWindow(request: WindowOpenRequest, owner?: ControlConnection, host?: HostWindowStyle): Promise<void> {
    const held = this.windows.get(request.window);
    if (held && owner && (this.kept(held.owner) || this.released.has(request.window)) && !this.replaced.has(owner)) {
      this.released.delete(request.window);
      await this.adoptWindow(held, request, owner);
      return;
    }
    if (held) {
      throw new ControlRefusal(REQUEST_FAILED, `a window named '${request.window}' is already open`);
    }
    // With no tray to reach a hidden window, every application window is shown.
    const visible = request.visible || (!host && !this.helper!.trayAvailable);
    // A host window's page is on the host origin; every other window's on the app's.
    const destination = `${host ? this.hostOrigin!.origin : this.origin!.origin}${request.path}`;
    const window: HeldWindow = {
      name: request.window,
      ...(owner ? { owner } : {}),
      declaredVisible: request.visible,
      visible,
      ...(host ? { host: true } : {}),
      ...(host?.showWhenLoaded ? { showWhenLoaded: true } : {}),
      order: this.nextOrder++,
      ...(owner ? { declaration: request } : {}),
    };
    this.windows.set(window.name, window);
    try {
      await this.call(() =>
        this.helper!.openWindow({
          window: request.window,
          url: this.hostPages!.admissionUrl(request.window, destination),
          ...(request.title !== undefined ? { title: request.title } : {}),
          ...(request.size ? { size: request.size } : {}),
          ...(request.minSize ? { minSize: request.minSize } : {}),
          resizable: request.resizable,
          visible,
          remember: !host,
          decorated: host?.decorated ?? true,
          centered: host?.centered ?? false,
          onClose: request.onClose,
        }),
      );
    } catch (err) {
      this.windows.delete(window.name);
      this.hostPages!.windowClosed(window.name);
      throw err;
    }
    if (host) return;
    if (visible) {
      this.everShown = true;
      // The application's own first visible window replaces the host's.
      if (owner) await this.closeHostWindows();
    }
  }

  /**
   * A later generation opens a window a replaced one kept: the window stays as it
   * is, live geometry and page included, except for what the declaration changed.
   * Its page reloads through the application's live reload, unless its path changed.
   */
  private async adoptWindow(window: HeldWindow, request: WindowOpenRequest, owner: ControlConnection): Promise<void> {
    const before = window.declaration!;
    const update: WindowUpdate = { window: window.name };
    if (request.title !== before.title) update.title = request.title ?? this.options.need.productName;
    if (request.size && !sameSize(request.size, before.size)) update.size = request.size;
    if (!sameSize(request.minSize, before.minSize)) update.minSize = request.minSize ?? null;
    if (request.resizable !== before.resizable) update.resizable = request.resizable;
    if (request.onClose !== before.onClose) update.onClose = request.onClose;
    if (Object.keys(update).length > 1) await this.call(() => this.helper!.updateWindow(update));
    // With no tray to reach a hidden window, every application window is shown.
    const shown = (visible: boolean) => visible || !this.helper!.trayAvailable;
    if (shown(request.visible) !== shown(before.visible)) {
      const show = shown(request.visible);
      await this.call(() => (show ? this.helper!.showWindow(window.name) : this.helper!.hideWindow(window.name)));
      window.visible = show;
    }
    if (request.path !== before.path) {
      await this.call(() => this.helper!.navigateWindow(window.name, `${this.origin!.origin}${request.path}`));
    }
    window.owner = owner;
    window.declaration = request;
    window.declaredVisible = request.visible;
    if (window.visible) {
      this.everShown = true;
      await this.closeHostWindows();
    }
  }

  /** Whether an entry's owner is a replaced generation's connection, so a later one may adopt it. */
  private kept(owner: ControlConnection | undefined): owner is ControlConnection {
    return owner !== undefined && this.replaced.has(owner);
  }

  /** The connection a tray's notifications go to; none while its generation is replaced. */
  private liveTrayOwner(name: string): ControlConnection | undefined {
    const tray = this.trays.get(name);
    return tray && !this.replaced.has(tray.owner) ? tray.owner : undefined;
  }

  /** A generation started: what a replaced one kept and nothing adopted is closed. */
  private async closeUnclaimed(): Promise<void> {
    for (const window of [...this.windows.values()]) {
      if (!this.kept(window.owner)) continue;
      try {
        await this.closeWindow(window.name);
      } catch (err) {
        this.log((logger) => logger.error(`Desktop host: the window '${window.name}' no generation opened again could not be closed: ${(err as Error).message}`));
      }
    }
    for (const tray of [...this.trays.values()]) {
      if (!this.kept(tray.owner)) continue;
      this.trays.delete(tray.name);
      try {
        await goneWithTheHelper(this.helper!.closeTray(tray.name));
      } catch (err) {
        this.log((logger) => logger.error(`Desktop host: the tray icon '${tray.name}' no generation opened again could not be closed: ${(err as Error).message}`));
      }
    }
  }

  private async closeWindow(name: string): Promise<void> {
    const window = this.windows.get(name);
    if (!window) return;
    this.windows.delete(name);
    this.hostPages!.windowClosed(name);
    this.signin?.windowClosed(name);
    await this.call(() => goneWithTheHelper(this.helper!.closeWindow(name)));
  }

  private async openTray(request: TrayOpenRequest, owner: ControlConnection): Promise<{ available: boolean }> {
    if (!this.helper!.trayAvailable) return { available: false };
    const held = this.trays.get(request.tray);
    if (held && (this.kept(held.owner) || this.releasedTrays.has(request.tray)) && !this.replaced.has(owner)) {
      this.releasedTrays.delete(request.tray);
      await this.adoptTray(held, request, owner);
      return { available: true };
    }
    if (held) {
      throw new ControlRefusal(REQUEST_FAILED, `a tray icon named '${request.tray}' is already open`);
    }
    const answer = await this.call(() => this.helper!.openTray(request));
    if (answer.available) {
      this.trays.set(request.tray, { name: request.tray, owner, declaration: request });
      this.everShown = true;
    }
    return answer;
  }

  /**
   * A later generation opens a tray icon a replaced one kept: its icon, tooltip
   * and menu are replaced in place. A tooltip the declaration no longer names has
   * no in-place form, so then the icon is opened anew.
   */
  private async adoptTray(tray: HeldTray, request: TrayOpenRequest, owner: ControlConnection): Promise<void> {
    const before = tray.declaration;
    if (before.tooltip !== undefined && request.tooltip === undefined) {
      await this.call(() => this.helper!.closeTray(tray.name));
      const { available } = await this.call(() => this.helper!.openTray(request));
      if (!available) throw new ControlRefusal(REQUEST_FAILED, `the tray icon '${tray.name}' could not be opened again`);
    } else if (JSON.stringify(request) !== JSON.stringify(before)) {
      await this.call(() =>
        this.helper!.updateTray({
          tray: tray.name,
          icon: request.icon,
          monochrome: request.monochrome,
          ...(request.tooltip !== undefined ? { tooltip: request.tooltip } : {}),
          menu: request.menu,
        }),
      );
    }
    tray.owner = owner;
    tray.declaration = request;
  }

  /**
   * The user closed a window declared `onClose: close`. Once some window or tray
   * icon has been open, the application stops when that leaves no window visible
   * and no tray icon open: nothing is left to reach it by. An application that has
   * opened neither yet keeps running.
   */
  private windowClosedByUser(name: string): void {
    const window = this.windows.get(name);
    if (!window) return;
    this.windows.delete(name);
    this.hostPages!.windowClosed(name);
    this.signin?.windowClosed(name);
    if (window.host) {
      if (name === STARTUP_WINDOW) this.startupWindowClosedByUser();
      return;
    }
    // A replaced generation is not told: the window is forgotten, and the next generation opens it anew.
    if (window.owner && !this.replaced.has(window.owner)) window.owner.notify("Window.Closed", { window: name });
    this.stopWhenNothingIsVisible();
  }

  /** The user closed a window declared `onClose: hide`: it is hidden and still held. */
  private windowHiddenByUser(name: string): void {
    const window = this.windows.get(name);
    if (!window || window.host) return;
    window.visible = false;
    this.stopWhenNothingIsVisible();
  }

  private stopWhenNothingIsVisible(): void {
    if (!this.everShown || this.trays.size > 0) return;
    if ([...this.windows.values()].some((held) => !held.host && held.visible)) return;
    this.log((logger) => logger.info("Desktop host: no window is visible and no tray icon is open; stopping"));
    this.stop();
  }

  /**
   * The user closed the startup window before the application replaced it: an
   * open form is declined, a boot refusal is dismissed and not shown again, and
   * while the application is still starting the close asks the host to stop —
   * never under `--watch`, where the next edit starts another generation.
   */
  private startupWindowClosedByUser(): void {
    this.startupDismissed = true;
    const answered = this.flow.failed || this.flow.asking;
    this.flow.declineAsk();
    this.releaseRefusalWaiters();
    if (!answered && !this.flow.ended && !this.options.watch) this.stop();
  }

  private releaseRefusalWaiters(): void {
    for (const release of this.refusalWaiters.splice(0)) release();
  }

  /** A `window.open` on the app's origin: another host window. */
  private async openRequested(fromWindow: string, url: string): Promise<void> {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      this.log((logger) => logger.warn(`Desktop host: a window asked to open '${url}', which is not a URL`));
      return;
    }
    if (target.origin === this.hostOrigin!.origin) {
      // The helper opens nothing for these; a host page reached any other way than its own URL serves no window.
      this.log((logger) => logger.warn(`Desktop host: window '${fromWindow}' asked to open a page of the host's own; nothing opens`));
      return;
    }
    if (target.origin !== this.origin!.origin) {
      this.navigateExternally({ window: fromWindow, url });
      return;
    }
    const name = `telo.opened.${++this.hostWindows}`;
    try {
      await this.openWindow(
        { window: name, path: target.pathname + target.search, resizable: true, visible: true, onClose: "close" },
        undefined,
      );
    } catch (err) {
      this.log((logger) => logger.error(`Desktop host: a window opened from '${fromWindow}' could not be opened: ${(err as Error).message}`));
    }
  }

  private navigateExternally(navigation: ExternalNavigation): void {
    let scheme: string;
    try {
      scheme = new URL(navigation.url).protocol;
    } catch {
      scheme = "";
    }
    if (scheme !== "http:" && scheme !== "https:") {
      this.log((logger) =>
        logger.warn(
          `Desktop host: a window navigated to '${navigation.url}'; only an http or https address opens in the system browser`,
        ),
      );
      return;
    }
    this.options.openExternal(navigation.url);
    if (this.windows.has(navigation.window)) this.signin?.arm(navigation.window);
    for (const listener of this.navigationListeners) listener(navigation);
  }

  private helperExited(exit: HelperExit): void {
    if (this.quitAsked) {
      this.stop();
      return;
    }
    const why =
      exit.reason === "violation"
        ? `broke its protocol (${exit.message})`
        : exit.signal
          ? `was killed by ${exit.signal}`
          : `exited with code ${exit.code}`;
    this.log((logger) =>
      logger.error(`Desktop host: the desktop helper ${why} without being asked to quit; stopping`, undefined, {
        eventName: "ERR_DESKTOP_HOST_HELPER_EXITED",
      }),
    );
    this.exitCode = 1;
    this.flow.declineAsk();
    this.stop();
  }

  /** A helper request, its refusal answered in the protocol's codes. */
  private async call<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (err) {
      if (err instanceof DesktopHelperRequestError && err.code === UNKNOWN_ENTRY) throw new ControlRefusal(UNKNOWN_ENTRY, err.message);
      throw new ControlRefusal(REQUEST_FAILED, (err as Error).message);
    }
  }

  private log(write: (logger: Logger) => void): void {
    if (this.logger) write(this.logger);
    else this.pendingLog.push(write);
  }
}

function sameSize(a: Size | undefined, b: Size | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.width === b.width && a.height === b.height);
}

/** A close the helper cannot answer because it has exited is done: what it held went with it. */
async function goneWithTheHelper(close: Promise<void>): Promise<void> {
  try {
    await close;
  } catch (err) {
    if (!(err instanceof DesktopHelperGone)) throw err;
  }
}
