import { DESKTOP_HOST_TYPE, needParametersWithDefaults, type NeedEnvironmentEntry } from "@telorun/analyzer";
import { isModulePathSentinel } from "@telorun/templating";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAllDocuments } from "yaml";

import { loadNeedTable } from "../load-need-table.js";
import type { Logger } from "../logger.js";
import type { Output } from "../output.js";

/**
 * Whether `telo run` is the desktop host of an application, and what of its
 * `Telo.DesktopHost` need the host reads: the root declares one and the
 * environment sets neither of its fields. The need is read from the need table
 * over the whole graph, as `telo needs report` reads it.
 */

export interface DesktopHostNeed {
  /** The need's name on the root. */
  name: string;
  identifier: string;
  productName: string;
  /** Absolute path of the application icon, when the root names one. */
  icon?: string;
  /** The icon's path as the root wrote it, relative to its module (`icon.png`). */
  iconSource?: string;
  /** What the application shows while it starts, every default applied. */
  splashScreen: DesktopSplashScreen;
  /** The key of the root's `ports:` the windows show. */
  portKey: string;
  /** That entry's `default:`, when it declares one. */
  declaredPort?: number;
  showInDock: boolean;
  callbackPaths: string[];
  /** The environment variables the root's `variables:` / `secrets:` / `ports:` bind,
   *  which the helper is not handed. */
  declaredEnv: string[];
}

/** A value per appearance: one written once stands for both. */
export interface Themed<T> {
  light: T;
  dark: T;
}

/** A size in logical pixels. */
export interface LogicalSize {
  width: number;
  height: number;
}

/**
 * The need's `splashScreen`, read: `false`, the drawn screen or a page of the
 * module. A drawn screen's `image` is absolute PNG paths, `false` for none, or
 * `app-icon` — the application icon when the need names none, which the helper
 * draws as its built-in Telo icon.
 */
export type DesktopSplashScreen =
  | false
  | {
      kind: "drawn";
      image: Themed<string> | "app-icon" | false;
      text: string | false;
      background: Themed<string>;
      size: LogicalSize;
    }
  | {
      kind: "page";
      /** Absolute path of the module directory holding the page's `index.html`. */
      page: string;
      size: LogicalSize;
    };

const SPLASH_SIZE: LogicalSize = { width: 480, height: 320 };
const SPLASH_BACKGROUND: Themed<string> = { light: "#ffffff", dark: "#202020" };

export type DesktopHostReading =
  | { kind: "none" }
  | { kind: "host"; need: DesktopHostNeed }
  /** The load was refused; its refusals are printed and `process.exitCode` set. */
  | { kind: "refused" };

/**
 * `manifest` is what the command was handed (a packaged executable included);
 * `entryPath` the manifest it resolved to. Only an entry whose root document
 * names the built-in type at a `needs:` entry is loaded: a `supply: root` need is
 * always declared on the root, so every other application costs one parse.
 */
export async function readDesktopHostNeed(
  manifest: string,
  entryPath: string,
  env: NodeJS.ProcessEnv,
  log: Logger,
  out?: Output,
): Promise<DesktopHostReading> {
  if (!rootNamesDesktopHost(entryPath)) return { kind: "none" };
  const loaded = await loadNeedTable(manifest, log, "desktop host", out);
  if (!loaded) return { kind: "refused" };
  const entry = loaded.table.environment.find(
    (candidate): candidate is NeedEnvironmentEntry => !candidate.via && candidate.need.type === DESKTOP_HOST_TYPE,
  );
  if (!entry) return { kind: "none" };
  if (Object.values(entry.fields).some((field) => env[field.env] !== undefined && env[field.env] !== "")) {
    return { kind: "none" };
  }
  const shape = loaded.needType(entry.need.type!);
  const parameters = needParametersWithDefaults(shape, entry.need.parameters) as Record<string, unknown>;
  const portKey = parameters.port as string;
  const declaredDefault = (loaded.root.ports as Record<string, { default?: unknown }> | undefined)?.[portKey]?.default;
  const icon = parameters.icon;
  const iconAt = isModulePathSentinel(icon) ? rootModuleFile(icon.source, entry.declaredBy) : undefined;
  const productName = parameters.productName as string;
  return {
    kind: "host",
    need: {
      name: entry.need.name,
      identifier: parameters.identifier as string,
      productName,
      ...(isModulePathSentinel(icon) ? { ...(iconAt ? { icon: iconAt } : {}), iconSource: icon.source } : {}),
      splashScreen: splashScreenOf(parameters.splashScreen, { productName, icon: iconAt }, entry.declaredBy),
      portKey,
      ...(typeof declaredDefault === "number" && Number.isInteger(declaredDefault) ? { declaredPort: declaredDefault } : {}),
      showInDock: parameters.showInDock !== false,
      callbackPaths: Array.isArray(parameters.callbackPaths) ? (parameters.callbackPaths as string[]) : [],
      declaredEnv: declaredEnvNames(loaded.root),
    },
  };
}

function declaredEnvNames(root: Record<string, any>): string[] {
  const names: string[] = [];
  for (const block of ["variables", "secrets", "ports"]) {
    for (const entry of Object.values((root[block] ?? {}) as Record<string, { env?: unknown } | null>)) {
      if (typeof entry?.env === "string") names.push(entry.env);
    }
  }
  return names;
}

function rootNamesDesktopHost(entryPath: string): boolean {
  if (/^https?:\/\//i.test(entryPath)) return false;
  let file = path.resolve(entryPath);
  try {
    if (fs.statSync(file).isDirectory()) file = path.join(file, "telo.yaml");
    const [root] = parseAllDocuments(fs.readFileSync(file, "utf8"), { logLevel: "silent" });
    const needs = (root?.toJS({ maxAliasCount: -1 }) as { needs?: unknown } | null)?.needs;
    if (!needs || typeof needs !== "object") return false;
    return Object.values(needs as Record<string, unknown>).some(
      (need) => (need as { kind?: unknown } | null)?.kind === DESKTOP_HOST_TYPE,
    );
  } catch {
    // An entry that cannot be read is the kernel's load to refuse, with its own diagnostics.
    return false;
  }
}

/** A `!module-path` of the root module, as the absolute path it names; only a
 *  root on this machine's disk has one, and a remote root's window keeps the
 *  toolkit's icon. */
function rootModuleFile(relative: string, moduleSource: string): string | undefined {
  const file = moduleSource.startsWith("file:") ? fileURLToPath(moduleSource) : moduleSource;
  if (!path.isAbsolute(file)) return undefined;
  return path.resolve(path.dirname(file), relative);
}

/**
 * The splash screen the parameters describe, as the need table accepted them
 * (one of the three branches of `Telo.DesktopHost`'s `splashScreen`), with every
 * default applied: omitted is the drawn screen; a drawn screen's image is the
 * application icon, its text the product name.
 */
function splashScreenOf(
  written: unknown,
  application: { productName: string; icon: string | undefined },
  moduleSource: string,
): DesktopSplashScreen {
  if (written === false) return false;
  const splash = (written ?? {}) as Record<string, unknown>;
  const size = (splash.size as LogicalSize | undefined) ?? SPLASH_SIZE;
  if (splash.page !== undefined) return { kind: "page", page: splashFile(splash.page, moduleSource), size };
  const image = splash.image;
  const background = splash.background;
  return {
    kind: "drawn",
    image:
      image === false
        ? false
        : image === undefined
          ? application.icon !== undefined
            ? { light: application.icon, dark: application.icon }
            : "app-icon"
          : themed(image, (value) => splashFile(value, moduleSource)),
    text: splash.text === false ? false : typeof splash.text === "string" ? splash.text : application.productName,
    background: background === undefined ? SPLASH_BACKGROUND : themed(background, (value) => value as string),
    size,
  };
}

function themed<T>(value: unknown, read: (value: unknown) => T): Themed<T> {
  if (value !== null && typeof value === "object" && "light" in value && "dark" in value) {
    return { light: read(value.light), dark: read(value.dark) };
  }
  const one = read(value);
  return { light: one, dark: one };
}

/** A splash file the need table accepted — a `!module-path` of the root module. */
function splashFile(value: unknown, moduleSource: string): string {
  const resolved = isModulePathSentinel(value) ? rootModuleFile(value.source, moduleSource) : undefined;
  if (resolved === undefined) {
    throw new Error(
      `The desktop host reads its splash screen from a module on this machine's disk, and '${moduleSource}' is not one.`,
    );
  }
  return resolved;
}
