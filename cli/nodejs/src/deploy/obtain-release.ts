import {
  ReleaseSignatureError,
  currentReleaseKeys,
  isSemver,
  releaseFileCheck,
  verifyRelease,
  type CurrentReleaseKeys,
  type EnvelopeInput,
  type ReleaseFile,
  type ReleaseKey,
  type ReleasePayload,
  type VerifiedRelease,
} from "@telorun/release-signature";
import { OciDigestMismatchError } from "@telorun/oci-client";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { readTarGz } from "@telorun/kernel";
import { RELEASE_BINARY_TARGETS, binaryFromArchive, carriersRoot, hostReleaseTarget } from "../release-binary.js";
import { userReleaseKeys, type AcceptedReleaseKeys } from "./accepted-release-keys.js";
import { DEPLOY_CONTRACTS, lowestSupportedTelo } from "./deploy-contract.js";
import { DeployReleaseError } from "./release-unavailable.js";
import { PlaceUnanswered, githubReleases, type ReleaseEnvelopes, type ReleasePlace } from "./release-places.js";

/** A telo release on this machine, verified, and how to run it. */
export interface ObtainedRelease {
  readonly version: string;
  /** The deploy contract generation both it and this CLI speak. */
  readonly contract: number;
  readonly command: string;
  readonly args: readonly string[];
}

export interface ObtainReleaseOptions {
  readonly version: string;
  /** Asked in order once the cache holds nothing. */
  readonly places?: readonly ReleasePlace[];
  readonly report?: (message: string) => void;
  /** Where releases are kept: `<root>/<version>/`. */
  readonly cacheRoot?: string | null;
  /** This machine, in the release-asset spelling. */
  readonly target?: string | null;
  readonly acceptedKeys?: AcceptedReleaseKeys;
  readonly trust?: ReleaseTrust;
}

/** What a release is verified against; what this build embeds unless a test supplies its own. */
export interface ReleaseTrust {
  readonly roots: readonly ReleaseKey[];
  /** The release keys envelope. */
  readonly embedded: EnvelopeInput;
}

const ENVELOPES = { release: "release.dsse.json", keys: "release-keys.dsse.json" } as const;

/** Where a release's program is in the cache and how its archive is laid out. */
interface TargetLayout {
  /** The archive, as the release lists it. */
  readonly archive: string;
  /** Its program below `<root>/<version>/`. */
  readonly program: string;
  /** The archive's files, by their path below `<root>/<version>/`. */
  unpack(archive: Buffer): Promise<{ path: string; content: Buffer }[]>;
  command(program: string): { command: string; args: string[] };
}

/** The `-node` archive: the CLI as one script with what it needs beside it, for the platform with
 *  no binary, where a CLI necessarily runs under an installed Node. */
const NODE_TARGET = "linux-arm64-musl";
const NODE_PROGRAM = "telo.mjs";

function layoutOf(target: string, version: string): TargetLayout | undefined {
  const binary = RELEASE_BINARY_TARGETS[target];
  if (binary) {
    const archive = `telo-${version}-${target}.${binary.archive}`;
    const program = `telo-${target}${binary.exe}`;
    return {
      archive,
      program,
      unpack: async (bytes) => [{ path: program, content: await binaryFromArchive(bytes, archive, target, version) }],
      command: (file) => ({ command: file, args: [] }),
    };
  }
  if (target !== NODE_TARGET) return undefined;
  const root = `telo-${version}-${NODE_TARGET}-node`;
  const directory = `telo-${NODE_TARGET}-node`;
  return {
    archive: `${root}.tar.gz`,
    program: `${directory}/${NODE_PROGRAM}`,
    async unpack(bytes) {
      const files: { path: string; content: Buffer }[] = [];
      for (const entry of await readTarGz(bytes)) {
        const relative = entry.name.startsWith(`${root}/`) ? entry.name.slice(root.length + 1) : "";
        const segments = relative.split("/");
        if ("link" in entry || segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
          throw new DeployReleaseError("telo_release_unavailable", `${root}.tar.gz holds '${entry.name}', which is no file of it.`);
        }
        files.push({ path: `${directory}/${relative}`, content: Buffer.from(entry.content) });
      }
      return files;
    },
    command: (file) => ({ command: process.execPath, args: [file] }),
  };
}

/**
 * Release `version` of telo, ready to run: from the cache when it holds one that verifies, else
 * from the first place that answers. Nothing is run, or kept, that the installed build's own roots
 * do not vouch for — so whoever serves a release cannot choose its code.
 */
export async function obtainRelease(options: ObtainReleaseOptions): Promise<ObtainedRelease> {
  const { version, report = () => {} } = options;
  if (version.endsWith("+unreleased")) {
    throw new DeployReleaseError("telo_version_unsupported", `telo ${version} is another build's unreleased identity, which only that build can deploy on. Pass --telo <version> to deploy on a release.`, { version });
  }
  if (!isSemver(version) || version.includes("+")) {
    throw new DeployReleaseError("telo_version_unsupported", `'${version}' is not an exact published telo version.`, { version });
  }
  const target = options.target === undefined ? hostReleaseTarget() : options.target;
  const layout = target === null ? undefined : layoutOf(target, version);
  if (!layout) {
    throw new DeployReleaseError("telo_release_unavailable", `no telo release is published for ${target ?? `${process.platform} ${process.arch}`}.`, { version });
  }
  const cacheRoot = options.cacheRoot === undefined ? carriersRoot() : options.cacheRoot;
  if (!cacheRoot) {
    throw new DeployReleaseError("telo_release_unavailable", "there is no writable cache directory to keep a telo release in. Set TELO_APP_DIR to a writable path.", { version });
  }
  const directory = path.join(cacheRoot, version);
  const acceptedKeys = options.acceptedKeys ?? userReleaseKeys();
  let accepted: EnvelopeInput | undefined = await acceptedKeys.read();
  const keysInForce = (attached?: EnvelopeInput): CurrentReleaseKeys =>
    currentReleaseKeys({
      ...(attached === undefined ? {} : { attached }),
      ...(accepted === undefined ? {} : { accepted }),
      ...(options.trust ?? {}),
    });
  await verifiedFrom(undefined, () => keysInForce());
  const verify = async (envelopes: ReleaseEnvelopes): Promise<VerifiedRelease> => {
    const keys = keysInForce(envelopes.keys);
    // Kept before the release is judged: a revocation is learned whoever delivers it.
    if (keys.learned) {
      accepted = keys.learned;
      try {
        await acceptedKeys.accept(keys.learned);
      } catch (err) {
        report(`warning: the newer release keys this release carries could not be kept: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return verifyRelease({ keys, release: envelopes.release, expected: { product: "telo", version } });
  };
  const ready = (release: ReleasePayload): ObtainedRelease => ({
    version,
    contract: negotiateContract(release),
    ...layout.command(path.join(directory, layout.program)),
  });

  const cached = await cachedRelease(directory, layout, verify);
  if (cached) return ready(cached.release);

  const asked: { place: string; reason: string; unsigned: boolean }[] = [];
  for (const place of options.places ?? [githubReleases()]) {
    try {
      report(`looking for telo ${version} at ${place.name}`);
      const envelopes = await place.envelopes(version);
      const verified = await verifiedFrom(place, () => verify(envelopes));
      const obtained = ready(verified.release);
      const file = verified.release.files.find((candidate) => candidate.name === layout.archive);
      if (!file) throw new PlaceUnanswered(`the release lists no ${layout.archive}`);
      report(`fetching ${file.name} from ${place.name}`);
      const archive = await verifiedFile(place, version, file);
      await keep(directory, layout, envelopes, file, archive);
      return obtained;
    } catch (err) {
      if (!(err instanceof PlaceUnanswered)) throw err;
      asked.push({ place: place.name, reason: err.message, unsigned: err.unsigned });
    }
  }
  const places = asked.map(({ place, reason }) => ({ place, reason }));
  if (asked.some((answer) => answer.unsigned)) {
    throw new DeployReleaseError(
      "telo_version_unsupported",
      `telo ${version} is too old to deploy with: it carries no release signature. The lowest supported version is ${lowestSupportedTelo()}.`,
      { version, lowestSupported: lowestSupportedTelo(), places },
    );
  }
  throw new DeployReleaseError(
    "telo_release_unavailable",
    `telo ${version} is not in the cache and could not be obtained:\n` +
      asked.map(({ place, reason }) => `  ${place}: ${reason}`).join("\n"),
    { version, places },
  );
}

/** The highest contract generation a release and this CLI both speak. */
export function negotiateContract(release: ReleasePayload, spoken: readonly number[] = DEPLOY_CONTRACTS): number {
  const offered = release.contracts?.deploy ?? [];
  const common = offered.filter((generation) => spoken.includes(generation));
  if (common.length > 0) return Math.max(...common);
  const details = { version: release.version, offered, spoken };
  if (Math.min(...offered) > Math.max(...spoken)) {
    throw new DeployReleaseError(
      "telo_version_unsupported",
      `telo ${release.version} speaks a newer deploy contract (${offered.join(", ")}) than this telo (${spoken.join(", ")}). Upgrade this telo.`,
      details,
    );
  }
  throw new DeployReleaseError(
    "telo_version_unsupported",
    `telo ${release.version} speaks the deploy contract ${offered.join(", ")}, and this telo ${spoken.join(", ")}. ` +
      `The lowest supported version is ${lowestSupportedTelo()}.`,
    { ...details, lowestSupported: lowestSupportedTelo() },
  );
}

/** Work that verifies a signature, its refusal naming the place that served what it refuses. */
async function verifiedFrom<T>(place: ReleasePlace | undefined, work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (!(err instanceof ReleaseSignatureError)) throw err;
    throw new DeployReleaseError(
      "release_signature_invalid",
      place ? `${place.name}: ${err.message}` : err.message,
      place ? { place: place.name } : {},
      { cause: err },
    );
  }
}

/** A listed file whole, held to its signed size and hash as it arrives. */
async function verifiedFile(place: ReleasePlace, version: string, file: ReleaseFile): Promise<Buffer> {
  const check = releaseFileCheck(file);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for await (const chunk of await place.file(version, file)) {
      bytes += chunk.length;
      // More than it signed for is refused at the first byte too many.
      if (bytes > file.bytes) break;
      check.update(chunk);
      chunks.push(chunk);
    }
  } catch (err) {
    if (err instanceof OciDigestMismatchError) {
      throw new DeployReleaseError("release_signature_invalid", `${place.name}: ${file.name} does not match its signed SHA-256.`, { place: place.name }, { cause: err });
    }
    if (err instanceof PlaceUnanswered) throw err;
    throw new PlaceUnanswered(`${file.name} could not be read to its end: ${err instanceof Error ? err.message : String(err)}`, false, { cause: err });
  }
  await verifiedFrom(place, () => {
    if (bytes > file.bytes) throw new ReleaseSignatureError("release_signature_invalid", `${file.name} is larger than the signed ${file.bytes} bytes.`);
    check.finish();
  });
  return Buffer.concat(chunks);
}

/** What the cache records of an unpacked archive, beside its files. */
interface KeptArchive {
  /** The archive the files came out of, as the signed release lists it. */
  readonly archive: { readonly name: string; readonly sha256: string };
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
}

function recordFile(directory: string, layout: TargetLayout): string {
  return path.join(directory, `${layout.program.split("/")[0]}.release.json`);
}

/** The cached release when every byte of it is still what a verified release unpacked to. A binary
 *  kept without a signature (by `telo package`) is not one. */
async function cachedRelease(
  directory: string,
  layout: TargetLayout,
  verify: (envelopes: ReleaseEnvelopes) => Promise<VerifiedRelease>,
): Promise<VerifiedRelease | undefined> {
  let verified: VerifiedRelease;
  let kept: KeptArchive;
  try {
    const [release, keys, record] = await Promise.all([
      fsp.readFile(path.join(directory, ENVELOPES.release)),
      fsp.readFile(path.join(directory, ENVELOPES.keys)),
      fsp.readFile(recordFile(directory, layout), "utf8"),
    ]);
    verified = await verify({ release, keys });
    kept = JSON.parse(record) as KeptArchive;
  } catch (err) {
    // Nothing kept, or keys moved on since: the places are asked again.
    if (err instanceof ReleaseSignatureError || err instanceof SyntaxError) return undefined;
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  const listed = verified.release.files.find((file) => file.name === layout.archive);
  if (!listed || kept.archive?.name !== listed.name || kept.archive.sha256 !== listed.sha256) return undefined;
  if (!Array.isArray(kept.files) || !kept.files.some((file) => file.path === layout.program)) return undefined;
  for (const file of kept.files) {
    if ((await sha256OfFile(path.join(directory, file.path))) !== file.sha256) return undefined;
  }
  return verified;
}

async function sha256OfFile(file: string): Promise<string | undefined> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  return hash.digest("hex");
}

/** Unpack a verified archive into the cache, each file renamed into place, the record last. */
async function keep(
  directory: string,
  layout: TargetLayout,
  envelopes: ReleaseEnvelopes,
  file: ReleaseFile,
  archive: Buffer,
): Promise<void> {
  const files = await layout.unpack(archive);
  const record: KeptArchive = {
    archive: { name: file.name, sha256: file.sha256 },
    files: files.map(({ path: relative, content }) => ({
      path: relative,
      sha256: createHash("sha256").update(content).digest("hex"),
    })),
  };
  for (const { path: relative, content } of files) await place(path.join(directory, relative), content, 0o755);
  if (!layout.program.includes("/")) {
    // What `telo package` rechecks a cached binary against.
    await place(path.join(directory, `${layout.program}.sha256`), record.files[0]!.sha256);
  }
  await place(path.join(directory, ENVELOPES.release), envelopes.release);
  await place(path.join(directory, ENVELOPES.keys), envelopes.keys);
  await place(recordFile(directory, layout), `${JSON.stringify(record)}\n`);
}

async function place(file: string, content: string | Uint8Array, mode?: number): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const partial = `${file}.${randomUUID()}.partial`;
  await fsp.writeFile(partial, content, mode === undefined ? {} : { mode });
  await fsp.rename(partial, file);
}
