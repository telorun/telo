import { CreateSha256, Sha256Hasher, toHex } from "./sha256.js";
import { compareUtf8, utf8 } from "./paths.js";

export type ListingMode = "644" | "755" | "link";

export const LISTING_HEADER = "telo-archive-1\n";

/**
 * The digest listing `telo-archive-1`, hashed as entries arrive in path order. The index entry, which
 * travels first in the tar but sorts by its own path, is held until its place comes.
 */
export class ListingDigest {
  private readonly hasher: Sha256Hasher;
  private held: { path: string; line: string } | null = null;
  private last: string | null = null;

  constructor(create: CreateSha256) {
    this.hasher = create();
    this.hasher.update(utf8(LISTING_HEADER));
  }

  /** Holds the line of an entry that is out of order in the tar. */
  hold(path: string, mode: ListingMode, size: number, sha256: string): void {
    this.held = { path, line: lineOf(path, mode, size, sha256) };
  }

  add(path: string, mode: ListingMode, size: number, sha256: string): void {
    if (this.held !== null && compareUtf8(this.held.path, path) < 0) {
      this.hasher.update(utf8(this.held.line));
      this.held = null;
    }
    this.hasher.update(utf8(lineOf(path, mode, size, sha256)));
    this.last = path;
  }

  /** `sha256:<hex>` of the whole listing. */
  finish(): string {
    if (this.held !== null) {
      this.hasher.update(utf8(this.held.line));
      this.held = null;
    }
    return `sha256:${toHex(this.hasher.digest())}`;
  }

  get lastPath(): string | null {
    return this.last;
  }
}

function lineOf(path: string, mode: ListingMode, size: number, sha256: string): string {
  return `${mode} ${size} ${sha256} ${path}\n`;
}
