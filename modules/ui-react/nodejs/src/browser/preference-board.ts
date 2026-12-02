/** A viewer's pins and default for one set of presets, as kept: only what
 *  differs from the manifest, so a preset pinned by a later manifest reaches a
 *  viewer who changed only another pin. */
export interface Preferences {
  pinned: Readonly<Record<string, boolean>>;
  default?: string;
}

/** The preferences of one application, by where they are kept: each set of
 *  presets naming one key shares an entry, and every control naming it follows
 *  a change at once. */
export class PreferenceBoard {
  private readonly entries = new Map<string, { value: Preferences; listeners: Set<() => void> }>();

  private entry(id: string, load: () => Preferences) {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { value: load(), listeners: new Set() };
      this.entries.set(id, entry);
    }
    return entry;
  }

  read(id: string, load: () => Preferences): Preferences {
    return this.entry(id, load).value;
  }

  write(id: string, value: Preferences): void {
    const entry = this.entry(id, () => value);
    entry.value = value;
    for (const listener of [...entry.listeners]) listener();
  }

  subscribe(id: string, load: () => Preferences, listener: () => void): () => void {
    const { listeners } = this.entry(id, load);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
}

