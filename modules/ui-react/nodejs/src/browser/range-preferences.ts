import { useContext, useSyncExternalStore } from "react";
import type { PresetsSpec } from "./date-range-entry.js";
import { browserStorage } from "./filter-state.js";
import { useHostStore, type HostStore } from "./host.js";
import { RendererContext } from "./renderer-context.js";
import type { Preferences } from "./preference-board.js";

export type { Preferences };

const VERSION = 1;
const NONE: Preferences = { pinned: {} };

/** The storage key of a set of presets' preferences, scoped by where the application is mounted. */
export const preferencesKey = (mount: string, key: string): string => `telo.ui:${mount === "" ? "/" : mount}:r:${key}`;

/** What a stored entry holds: pins and a default are kept whole, since another
 *  set of presets naming the same key may hold the names this one lacks; only
 *  what this renderer did not write is dropped. `stale` says the entry is to be
 *  rewritten. */
export function readPreferences(text: string | null): { preferences: Preferences; stale: boolean } {
  if (text === null) return { preferences: NONE, stale: false };
  let entry: { v?: unknown; pinned?: unknown; default?: unknown };
  try {
    entry = JSON.parse(text);
  } catch {
    return { preferences: NONE, stale: true };
  }
  if (entry === null || typeof entry !== "object" || entry.v !== VERSION) return { preferences: NONE, stale: true };
  let stale = false;
  const pinned: Record<string, boolean> = {};
  const written = entry.pinned !== null && typeof entry.pinned === "object" && !Array.isArray(entry.pinned) ? (entry.pinned as Record<string, unknown>) : {};
  if (written !== entry.pinned && entry.pinned !== undefined) stale = true;
  for (const [name, on] of Object.entries(written)) {
    if (typeof on === "boolean") pinned[name] = on;
    else stale = true;
  }
  const preferences: Preferences = { pinned };
  if (entry.default !== undefined) {
    if (typeof entry.default === "string") preferences.default = entry.default;
    else stale = true;
  }
  return { preferences, stale };
}

/** The entry written for preferences. */
export const writtenPreferences = (preferences: Preferences): string =>
  JSON.stringify({ v: VERSION, pinned: preferences.pinned, ...(preferences.default !== undefined ? { default: preferences.default } : {}) });

/** The presets pinned, in their order: the manifest's pins, as the viewer changed them. */
export const pinnedNames = (presets: PresetsSpec, preferences: Preferences): string[] =>
  presets.items.map((item) => item.name).filter((name) => preferences.pinned[name] ?? presets.initialPins.includes(name));

/** Preferences with a preset pinned or unpinned, an entry the manifest says already removed. */
export function withPin(presets: PresetsSpec, preferences: Preferences, name: string, on: boolean): Preferences {
  const pinned = { ...preferences.pinned };
  if (presets.initialPins.includes(name) === on) delete pinned[name];
  else pinned[name] = on;
  return { ...preferences, pinned };
}

/** Preferences with the viewer's default set, or reset to the presets' own with null. */
export function withDefault(presets: PresetsSpec, preferences: Preferences, name: string | null): Preferences {
  const next: Preferences = { pinned: preferences.pinned };
  return name === null || name === presets.default ? next : { ...next, default: name };
}

/** Where a set of presets' preferences live: its store and key, or — with no
 *  state — the control `owner` alone, in memory. */
function placeOf(prefix: string, presets: PresetsSpec, owner: string): { id: string; storage?: Storage; at?: string } {
  if (presets.state === null) return { id: `own:${owner}` };
  const at = preferencesKey(prefix, presets.state.key);
  const type = presets.state.store.type;
  return { id: `${type}:${at}`, ...(type === "memory" ? {} : { storage: browserStorage(type), at }) };
}

/** The default a set of presets can hold: none when it names no preset of theirs. */
const defaultOf = (presets: PresetsSpec, preferences: Preferences): string | null =>
  preferences.default !== undefined && presets.items.some((item) => item.name === preferences.default) ? preferences.default : null;

/** Read a place's whole entry, rewriting one this renderer did not write. */
function loader(place: ReturnType<typeof placeOf>): () => Preferences {
  return () => {
    if (!place.storage || !place.at) return NONE;
    const read = readPreferences(place.storage.getItem(place.at));
    if (read.stale) store(place, read.preferences);
    return read.preferences;
  };
}

function store(place: ReturnType<typeof placeOf>, preferences: Preferences): void {
  if (!place.storage || !place.at) return;
  try {
    if (Object.keys(preferences.pinned).length === 0 && preferences.default === undefined) place.storage.removeItem(place.at);
    else place.storage.setItem(place.at, writtenPreferences(preferences));
  } catch (error) {
    console.error(`The browser refuses to keep date range presets, so they are kept in memory: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A viewer's preferences for a set of presets as they stand now. */
export function currentPreferences(host: HostStore, prefix: string, presets: PresetsSpec | null, owner: string): Preferences {
  if (presets === null) return NONE;
  const place = placeOf(prefix, presets, owner);
  const whole = host.preferences.read(place.id, loader(place));
  const own = defaultOf(presets, whole);
  return own === null ? { pinned: whole.pinned } : { pinned: whole.pinned, default: own };
}

export interface PresetPreferences {
  /** The presets pinned, in their order. */
  pinned: string[];
  /** The viewer's own default, where they chose one. */
  viewerDefault: string | null;
  pin(name: string, on: boolean): void;
  /** Make a preset the viewer's default, or go back to the presets' own with null. */
  makeDefault(name: string | null): void;
}

/** A viewer's pins and default for a control's presets, followed as any control sharing them changes them. */
export function usePresetPreferences(presets: PresetsSpec | null, owner: string): PresetPreferences {
  const host = useHostStore();
  const { prefix } = useContext(RendererContext);
  const place = presets === null ? undefined : placeOf(prefix, presets, owner);
  const load = presets === null || place === undefined ? () => NONE : loader(place);
  const preferences = useSyncExternalStore(
    (listener) => (place ? host.preferences.subscribe(place.id, load, listener) : () => {}),
    () => (place ? host.preferences.read(place.id, load) : NONE),
  );
  const write = (next: Preferences) => {
    if (!place) return;
    host.preferences.write(place.id, next);
    store(place, next);
  };
  return {
    pinned: presets === null ? [] : pinnedNames(presets, preferences),
    viewerDefault: presets === null ? null : defaultOf(presets, preferences),
    pin: (name, on) => presets && write(withPin(presets, preferences, name, on)),
    makeDefault: (name) => presets && write(withDefault(presets, preferences, name)),
  };
}
