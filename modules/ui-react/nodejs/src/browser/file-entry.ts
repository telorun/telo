import type { OwnText } from "./ui-error.js";

/** A file a field holds, under the key its row is listed by. */
export interface HeldFile {
  key: string;
  file: File;
}

let counter = 0;

/** A key no other held file has. */
export const nextFileKey = (): string => `file-${++counter}`;

/**
 * What a file field holds while values are entered: the files chosen, in
 * order, and the texts of what its last pick or drop refused. A file is never
 * a value of the address or a store, so this stands only in the form's memory;
 * its JSON, which a form compares and keeps values by, names each file and
 * the refusals.
 */
export class ChosenFiles {
  constructor(
    readonly items: readonly HeldFile[] = [],
    readonly refusals: readonly OwnText[] = [],
  ) {}

  toJSON(): unknown {
    return { files: this.items.map(({ key, file }) => [key, file.name, file.size]), refused: this.refusals };
  }

  /** What the field sends: nothing, a file, or for a list the files in order. */
  stored(multiple: boolean): File | File[] | undefined {
    if (this.items.length === 0) return undefined;
    return multiple ? this.items.map(({ file }) => file) : this.items[0].file;
  }
}
