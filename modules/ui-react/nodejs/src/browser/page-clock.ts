import { liveMilliseconds, liveSeconds, pinClock } from "./ambient-roots.js";

/** A place on the page that reads `clock`. */
export interface ClockSite {
  /** What the site shows now, over the instant the tick pinned: the outcomes of every clock-reading value it draws. */
  evaluate(): string;
  /** The site's result changed: draw it again. */
  redraw(): void;
}

interface Held {
  last: string;
}

/**
 * The page's one tick. It runs on each whole second of the corrected clock for
 * as long as a site reads `clock` and the document is visible: every site is
 * evaluated in one batch over one pinned instant, and only those whose result
 * changed are redrawn, all in one animation frame. A site that registers is
 * evaluated once at that moment, as the first reading its changes are judged
 * against; its owner registers it only while what holds it is drawn.
 */
class PageClock {
  private readonly sites = new Map<ClockSite, Held>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private frame: { cancel(): void } | undefined;
  private lastTick = 0;
  private listening = false;

  register(site: ClockSite): () => void {
    this.sites.set(site, { last: site.evaluate() });
    if (this.sites.size === 1) this.start();
    return () => {
      this.sites.delete(site);
      if (this.sites.size === 0) this.stop();
    };
  }

  /** The site has just been drawn: what it shows now is what its changes are judged against. */
  rebase(site: ClockSite): void {
    const held = this.sites.get(site);
    if (held) held.last = site.evaluate();
  }

  get ticking(): boolean {
    return this.sites.size > 0;
  }

  private start(): void {
    this.lastTick = liveSeconds();
    if (!this.listening) {
      document.addEventListener("visibilitychange", this.visibility);
      this.listening = true;
    }
    if (document.visibilityState !== "hidden") this.schedule();
  }

  private stop(): void {
    this.cancel();
    if (this.listening) document.removeEventListener("visibilitychange", this.visibility);
    this.listening = false;
    pinClock(undefined);
  }

  private cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.frame?.cancel();
    this.frame = undefined;
  }

  /** The next whole second of the corrected clock. */
  private schedule(): void {
    const into = 1000 - (((liveMilliseconds() % 1000) + 1000) % 1000);
    this.timer = setTimeout(this.fire, into);
  }

  private readonly fire = (): void => {
    this.timer = undefined;
    if (document.visibilityState === "hidden") return;
    this.frame = nextFrame(() => {
      this.frame = undefined;
      this.tick();
    });
  };

  /** A tick, unless the second has not come yet. */
  private tick(): void {
    const seconds = liveSeconds();
    if (seconds !== this.lastTick) {
      this.lastTick = seconds;
      this.batch(seconds);
    }
    this.schedule();
  }

  private readonly visibility = (): void => {
    if (document.visibilityState === "hidden") {
      this.cancel();
      pinClock(undefined);
      return;
    }
    this.cancel();
    this.lastTick = liveSeconds();
    this.batch(this.lastTick);
    this.schedule();
  };

  private batch(seconds: number): void {
    pinClock(seconds);
    const changed: ClockSite[] = [];
    for (const [site, held] of this.sites) {
      const result = site.evaluate();
      if (result !== held.last) changed.push(site);
      held.last = result;
    }
    for (const site of changed) site.redraw();
  }
}

/** Runs `run` in the next animation frame, or after a macrotask where the document has none. */
function nextFrame(run: () => void): { cancel(): void } {
  if (typeof requestAnimationFrame === "function") {
    const handle = requestAnimationFrame(run);
    return { cancel: () => cancelAnimationFrame(handle) };
  }
  const handle = setTimeout(run, 0);
  return { cancel: () => clearTimeout(handle) };
}

export const pageClock = new PageClock();
