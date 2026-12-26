import type { LoadedFile, ParseError } from "./loaded-types.js";
import { parseYamlText, restoredYaml, type ParsedYaml } from "./parse-loaded-file.js";
import type { DocumentPosition } from "./position-metadata.js";
import type { YamlParseCache } from "./yaml-parse-cache.js";

/**
 * Whether a loader's parses are kept, and the store they are restored from. A
 * parse is kept for as long as its cell is reachable, so an edited file's old
 * parse goes with the last file read from it.
 */
export class ParseRetention {
  cache: YamlParseCache | undefined;
  private kept: WeakMap<ParseCell, ParsedYaml> | undefined = new WeakMap();

  hold(): void {
    this.kept ??= new WeakMap();
  }

  release(): void {
    this.kept = undefined;
  }

  /** Keeps `parsed` for `cell`; false, keeping nothing, once released. */
  keep(cell: ParseCell, parsed: ParsedYaml): boolean {
    return this.kept?.set(cell, parsed) !== undefined;
  }

  keptFor(cell: ParseCell): ParsedYaml | undefined {
    return this.kept?.get(cell);
  }
}

/**
 * One source text and its parse. The text, the parse errors and each document's
 * line stay with the cell; the rest of the parse is derived from the text again
 * when it is read after its loader let it go, and then lasts only as long as
 * something uses it.
 *
 * Nothing here may capture a parse in a closure: every loaded file reaches its
 * cell, so that would keep the parse for good.
 */
export class ParseCell {
  readonly parseErrors: readonly ParseError[];
  /** Each document's position, its table read through the cell. */
  readonly positions: DocumentPosition[];
  /** The parse last read once released. Never made while parses are kept: making
   *  a WeakRef holds its target until the event loop turns, which a host loading
   *  graph after graph without waiting on I/O never lets happen. */
  private last: WeakRef<ParsedYaml> | undefined;

  constructor(
    private readonly source: string,
    readonly text: string,
    private readonly retention: ParseRetention,
  ) {
    const restored = this.restored();
    const parsed = restored ?? parseYamlText(text);
    if (!restored && parsed.parseErrors.length === 0) {
      retention.cache?.write(source, text, { manifests: parsed.manifests, positions: parsed.positions });
    }
    this.parseErrors = parsed.parseErrors;
    this.positions = parsed.positions.map(({ sourceLine }, index) => positionIn(this, sourceLine, index));
    this.remember(parsed);
  }

  /** The parse: the one kept, else the one still in use, else a new one. */
  read(): ParsedYaml {
    const kept = this.retention.keptFor(this);
    if (kept) return kept;
    const inUse = this.last?.deref();
    if (inUse && !this.retention.keep(this, inUse)) return inUse;
    const parsed = inUse ?? this.restored() ?? parseYamlText(this.text);
    this.remember(parsed);
    return parsed;
  }

  private remember(parsed: ParsedYaml): void {
    this.last = this.retention.keep(this, parsed) ? undefined : new WeakRef(parsed);
  }

  /** `file`, of this text, with its `yaml` documents and their AST read through the cell. */
  withDocuments(file: Omit<LoadedFile, "documents" | "astDocuments">): LoadedFile {
    return Object.defineProperties(file, {
      documents: { get: () => this.read().documents, enumerable: true },
      astDocuments: { get: () => this.read().astDocuments, enumerable: true },
    }) as LoadedFile;
  }

  private restored(): ParsedYaml | undefined {
    const cached = this.retention.cache?.read(this.source, this.text);
    return cached && restoredYaml(this.text, cached);
  }
}

function positionIn(cell: ParseCell, sourceLine: number, index: number): DocumentPosition {
  return {
    sourceLine,
    get positionIndex() {
      return cell.read().positions[index]!.positionIndex;
    },
  };
}
