import * as fs from "node:fs";
import * as path from "node:path";
import { gitSync } from "./git.js";

/** Whether an author's file is carried with its executable bit. */
export type IsExecutable = (file: string) => boolean;

/**
 * The owner's `x` bit; on Windows, whose files have none, the mode git records. A file git does not
 * track there, or one outside a repository, is not executable.
 */
export function executableBit(
  platform: NodeJS.Platform = process.platform,
  recordedModes: (directory: string) => ReadonlyMap<string, string> = gitModes,
): IsExecutable {
  if (platform !== "win32") return (file) => (fs.statSync(file).mode & 0o100) !== 0;
  const byDirectory = new Map<string, ReadonlyMap<string, string>>();
  return (file) => {
    const directory = path.dirname(file);
    let modes = byDirectory.get(directory);
    if (!modes) byDirectory.set(directory, (modes = recordedModes(directory)));
    return modes.get(path.basename(file)) === "100755";
  };
}

/** The mode git's index records for each tracked file of one directory. */
export function gitModes(directory: string): ReadonlyMap<string, string> {
  let listing: string;
  try {
    listing = gitSync(directory, ["ls-files", "--stage", "-z", "--", "."]);
  } catch {
    // No git, or no repository here: nothing records a mode.
    return new Map();
  }
  const modes = new Map<string, string>();
  for (const line of listing.split("\0")) {
    const [, mode, name] = /^(\d{6}) [0-9a-f]+ \d\t(.+)$/s.exec(line) ?? [];
    if (mode !== undefined && name !== undefined && !name.includes("/")) modes.set(name, mode);
  }
  return modes;
}
