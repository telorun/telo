import { serializeEnvelope, statedKeysVersion, type DsseEnvelope } from "@telorun/release-signature";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { writeFileAtomically } from "../atomic-file.js";
import { userAppDirectory } from "../desktop/desktop-app-directory.js";
import { takeLockFile } from "../lock-file.js";

/**
 * The release keys envelope of the highest version this user's CLI has accepted: a release signed by
 * a key revoked since is refused, however it is served.
 */
export interface AcceptedReleaseKeys {
  /** The envelope's text; undefined when none was accepted yet. */
  read(): Promise<string | undefined>;
  /** Keep `envelope`, which verified, unless a higher version is held. */
  accept(envelope: DsseEnvelope): Promise<void>;
}

const FILE = "release-keys.dsse.json";

/** Kept as `release-keys.dsse.json` in the user's telo directory, beside `credentials.json`. */
export function userReleaseKeys(directory: string | null = userAppDirectory("telo")): AcceptedReleaseKeys {
  const unusable = (): Error =>
    new Error("there is no per-user directory to keep the accepted release keys in (HOME, or LOCALAPPDATA on Windows, is unset).");
  const read = async (): Promise<string | undefined> => {
    if (!directory) return undefined;
    const file = path.join(directory, FILE);
    let text: string;
    try {
      text = await fsp.readFile(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new Error(`${file} cannot be read: ${(err as Error).message}`, { cause: err });
    }
    if (statedKeysVersion(text) === null) {
      throw new Error(`${file} does not hold a release keys envelope. Delete it to start from the keys this telo embeds.`);
    }
    return text;
  };
  const holds = async (version: number): Promise<boolean> => {
    const held = await read();
    return held !== undefined && statedKeysVersion(held)! >= version;
  };
  return {
    read,
    async accept(envelope) {
      if (!directory) throw unusable();
      const version = statedKeysVersion(envelope);
      if (version === null) throw new Error("an accepted release keys envelope states no version.");
      if (await holds(version)) return;
      await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
      const file = path.join(directory, FILE);
      const lock = await takeLockFile(`${file}.lock`, { staleMs: 30_000, waitMs: 10_000 });
      try {
        // Another process may have accepted a higher one since.
        if (await holds(version)) return;
        await writeFileAtomically(file, serializeEnvelope(envelope), { lock });
      } finally {
        await lock.release();
      }
    },
  };
}
