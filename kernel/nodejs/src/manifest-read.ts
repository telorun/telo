import {
  ManifestSourceFailure,
  sourceFailureOf,
  type ManifestArtifact,
  type ManifestSource,
  type ManifestTextProblem,
  type SourceFailureKind,
} from "@telorun/analyzer";
import { RuntimeError } from "@telorun/sdk";
import { LinkAnswerError, type RuntimeLink } from "./runtime-link.js";

/**
 * `Manifest.Read` (`kernel/specs/runtime-seam.md`): a child process resolves no
 * manifest of its own. It mirrors its parent's chain of manifest sources, one
 * source per parent source with the operations that source has, and every
 * operation is answered by the parent's source — so a source a host injected
 * (in memory, an editor's buffers) serves the child, and the child resolves
 * every URL exactly as its parent does. A grandchild asks one level up.
 */

/** The optional operations of a manifest source, as `Manifest.Read` names them. */
const OPTIONAL_OPERATIONS = [
  "resolveRelativeImport",
  "expandGlob",
  "resolveOwnerOf",
  "entryAt",
  "readHead",
  "locate",
  "listDirectory",
] as const;

type OptionalOperation = (typeof OPTIONAL_OPERATIONS)[number];

/** The parent's half: answers each `Manifest.Read` from its own chain, highest priority first. */
export class ManifestReadServer {
  constructor(private readonly sources: readonly ManifestSource[]) {}

  async answer(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const operation = String(payload.operation);
    if (operation === "sources") {
      return {
        sources: this.sources.map((source) => ({
          operations: OPTIONAL_OPERATIONS.filter((name) => typeof source[name] === "function"),
        })),
      };
    }
    if (operation === "supports") {
      const index = this.sources.findIndex((source) => source.supports(String(payload.url)));
      return { index: index === -1 ? null : index };
    }
    const source = this.sources[Number(payload.index)];
    if (!source) throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `Manifest.Read names no source ${String(payload.index)}`);
    const base = String(payload.base);
    const relative = String(payload.relative);
    try {
      switch (operation) {
        case "read": {
          const { text, source: canonical, artifact } = await source.read(String(payload.url));
          return {
            text,
            source: canonical,
            ...(artifact ? { artifact: { digest: artifact.digest, path: artifact.path } } : {}),
          };
        }
        case "resolveRelative":
          return { url: source.resolveRelative(base, relative) };
        case "resolveRelativeImport":
          return { url: (await this.optional(source, "resolveRelativeImport").call(source, base, relative)) ?? null };
        case "expandGlob":
          return { urls: await this.optional(source, "expandGlob").call(source, base, payload.patterns as string[]) };
        case "resolveOwnerOf":
          return { url: await this.optional(source, "resolveOwnerOf").call(source, String(payload.url)) };
        case "entryAt":
          return { entry: (await this.optional(source, "entryAt").call(source, base, relative)) ?? null };
        case "readHead":
          return {
            head: (await this.optional(source, "readHead").call(source, base, relative, Number(payload.length))) ?? null,
          };
        case "locate":
          return { location: this.optional(source, "locate").call(source, base, relative) };
        case "listDirectory":
          return { names: (await this.optional(source, "listDirectory").call(source, base, relative)) ?? null };
      }
    } catch (err) {
      throw readFailureAnswer(err);
    }
    throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `Manifest.Read names no operation '${operation}'`);
  }

  private optional<K extends OptionalOperation>(source: ManifestSource, name: K): NonNullable<ManifestSource[K]> {
    const operation = source[name];
    if (typeof operation !== "function") {
      throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `Manifest.Read asked a source for '${name}', which it does not have`);
    }
    return operation as NonNullable<ManifestSource[K]>;
  }
}

/** What a source refused with, as an error answer the child rebuilds it from. */
function readFailureAnswer(err: unknown): LinkAnswerError {
  const message = err instanceof Error ? err.message : String(err);
  const failure = sourceFailureOf(err);
  if (failure) {
    return new LinkAnswerError("ERR_MANIFEST_READ_FAILED", message, {
      error: "source-failure",
      sourceFailure: failure.sourceFailure,
      location: failure.location,
      ...(failure.status !== undefined ? { status: failure.status } : {}),
      ...(failure.askedOf !== undefined ? { askedOf: [...failure.askedOf] } : {}),
      ...(failure.textProblem !== undefined ? { textProblem: { ...failure.textProblem } } : {}),
    });
  }
  if (err instanceof RuntimeError) return new LinkAnswerError(err.code, message, { error: "coded" });
  return new LinkAnswerError("ERR_MANIFEST_READ_FAILED", message, { error: "uncoded" });
}

/** The error a source raised in the parent, as the child's loader reads it. */
function rebuiltFailure(err: unknown): unknown {
  if (!(err instanceof LinkAnswerError)) return err;
  const data = (err.data ?? {}) as {
    error?: string;
    sourceFailure?: SourceFailureKind;
    location?: string;
    status?: number;
    askedOf?: string[];
    textProblem?: ManifestTextProblem;
  };
  if (data.error === "source-failure" && data.sourceFailure && data.location !== undefined) {
    return new ManifestSourceFailure(data.sourceFailure, data.location, {
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.askedOf !== undefined ? { askedOf: data.askedOf } : {}),
      ...(data.textProblem !== undefined ? { textProblem: data.textProblem } : {}),
    });
  }
  if (data.error === "coded") return new RuntimeError(err.code, err.message);
  if (data.error === "uncoded") return new Error(err.message);
  return err;
}

/** The child's half: its parent's chain, highest priority first. */
export async function linkedManifestSources(link: RuntimeLink): Promise<ManifestSource[]> {
  const { sources } = (await link.request("Manifest.Read", { operation: "sources" })) as {
    sources: Array<{ operations: string[] }>;
  };
  const servedBy = new Map<string, number | null>();
  const indexFor = (url: string): number | null => {
    let index = servedBy.get(url);
    if (index === undefined) {
      index = (link.requestSync("Manifest.Read", { operation: "supports", url }).index ?? null) as number | null;
      servedBy.set(url, index);
    }
    return index;
  };
  const sync = (payload: Record<string, unknown>): Record<string, unknown> => {
    try {
      return link.requestSync("Manifest.Read", payload);
    } catch (err) {
      throw rebuiltFailure(err);
    }
  };
  const ask = async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      return await link.request("Manifest.Read", payload);
    } catch (err) {
      throw rebuiltFailure(err);
    }
  };

  return sources.map(({ operations }, index): ManifestSource => {
    const has = new Set(operations);
    const source: ManifestSource = {
      supports: (url) => indexFor(url) === index,
      read: async (url) => {
        const answer = await ask({ operation: "read", index, url });
        const artifact = answer.artifact as ManifestArtifact | undefined;
        return { text: String(answer.text), source: String(answer.source), ...(artifact ? { artifact } : {}) };
      },
      resolveRelative: (base, relative) => String(sync({ operation: "resolveRelative", index, base, relative }).url),
    };
    if (has.has("resolveRelativeImport")) {
      source.resolveRelativeImport = async (base, relative) =>
        ((await ask({ operation: "resolveRelativeImport", index, base, relative })).url ?? undefined) as string | undefined;
    }
    if (has.has("expandGlob")) {
      source.expandGlob = async (base, patterns) =>
        (await ask({ operation: "expandGlob", index, base, patterns })).urls as string[];
    }
    if (has.has("resolveOwnerOf")) {
      source.resolveOwnerOf = async (url) => (await ask({ operation: "resolveOwnerOf", index, url })).url as string | null;
    }
    if (has.has("entryAt")) {
      source.entryAt = async (base, relative) =>
        ((await ask({ operation: "entryAt", index, base, relative })).entry ?? undefined) as "file" | "directory" | undefined;
    }
    if (has.has("readHead")) {
      source.readHead = async (base, relative, length) =>
        ((await ask({ operation: "readHead", index, base, relative, length })).head ?? undefined) as Uint8Array | undefined;
    }
    if (has.has("locate")) {
      source.locate = (base, relative) => String(sync({ operation: "locate", index, base, relative }).location);
    }
    if (has.has("listDirectory")) {
      source.listDirectory = async (base, relative) =>
        ((await ask({ operation: "listDirectory", index, base, relative })).names ?? undefined) as string[] | undefined;
    }
    return source;
  });
}
