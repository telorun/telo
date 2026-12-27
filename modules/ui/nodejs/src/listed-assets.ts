import { RuntimeError } from "@telorun/sdk";
import type { AssetFile } from "./composite.js";

const named = (asset: AssetFile): string => `${asset.digest}/${asset.name}`;

/**
 * The files of what is called per request through `invoke` alone: those of its
 * answer to the call made with no request, while its holder was prepared. Only
 * these are served, so an answer naming another is refused.
 */
export class ListedAssets {
  private readonly listed: ReadonlySet<string>;

  constructor(
    /** What answered, as a refusal names it. */
    private readonly subject: string,
    /** Whose files every answer lists, as a refusal says it. */
    private readonly names: string,
    readonly assets: AssetFile[] = [],
  ) {
    this.listed = new Set(assets.map(named));
  }

  /** Refuse an answer for a request naming a file the first answer did not. */
  check(assets: AssetFile[] = []): void {
    const unlisted = assets.find((asset) => !this.listed.has(named(asset)));
    if (unlisted === undefined) return;
    throw new RuntimeError(
      "ERR_OUTPUT_INVALID",
      `${this.subject} answered the file '${unlisted.name}' for a request, and not when it was called with no request, so no browser could load it. List every file ${this.names} can name in every answer.`,
    );
  }
}
