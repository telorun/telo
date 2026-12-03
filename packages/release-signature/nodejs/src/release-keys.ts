import { envelopeOf, payloadJson, verifiedBy, type DsseEnvelope, type EnvelopeInput } from "./dsse.js";
import { EMBEDDED_RELEASE_KEYS } from "./embedded-release-keys.js";
import { EMBEDDED_ROOTS } from "./embedded-roots.js";
import { invalid, ReleaseSignatureError } from "./errors.js";
import { keyIdOf } from "./keys.js";
import { RELEASE_KEYS_PAYLOAD_TYPE, validateReleaseKeysPayload, type ReleaseKey, type ReleaseKeysPayload } from "./payloads.js";

export interface CurrentReleaseKeysOptions {
  /** The `release-keys.dsse.json` attached to a release. */
  attached?: EnvelopeInput;
  /** The envelope this installation last accepted. */
  accepted?: EnvelopeInput;
  /** This build's own unless a test supplies one. */
  embedded?: EnvelopeInput;
  /** The trusted roots; the embedded ones unless a test supplies its own. */
  roots?: readonly ReleaseKey[];
}

export interface CurrentReleaseKeys {
  /** The set in force: the highest version, never a union. */
  keys: ReleaseKeysPayload;
  envelope: DsseEnvelope;
  /**
   * The attached envelope when it verifies and is higher than the accepted one. Keep it as the new
   * accepted one at once, whatever becomes of the release that carried it.
   */
  learned: DsseEnvelope | null;
}

interface Candidate {
  keys: ReleaseKeysPayload;
  envelope: DsseEnvelope;
}

/**
 * The keys set in force among the attached, the accepted and the embedded envelope. The highest
 * version wins; on equal versions the embedded one, then the accepted one.
 */
export function currentReleaseKeys(options: CurrentReleaseKeysOptions = {}): CurrentReleaseKeys {
  const roots = rootMap(options.roots ?? EMBEDDED_ROOTS);
  const embedded = candidate(options.embedded ?? EMBEDDED_RELEASE_KEYS, roots, "The embedded release-keys envelope");
  if (embedded === null) throw invalid("The release-keys envelope this build embeds is not signed by a root it embeds.");

  const accepted = options.accepted === undefined ? null : acceptedCandidate(options.accepted, roots, embedded.keys.version);

  let attached: Candidate | null = null;
  if (options.attached !== undefined) {
    const envelope = readable(options.attached);
    // Signed by a root of this build and not readable as a keys set is a restriction it does not know.
    if (envelope !== null) attached = candidate(envelope, roots, "The attached release-keys envelope");
  }

  let current = embedded;
  for (const next of [accepted, attached]) if (next !== null && next.keys.version > current.keys.version) current = next;
  return {
    ...current,
    learned: attached !== null && (accepted === null || attached.keys.version > accepted.keys.version) ? attached.envelope : null,
  };
}

/**
 * The version an envelope's payload states, unverified: for comparing two envelopes that were
 * accepted. `null` when it states none.
 */
export function statedKeysVersion(input: EnvelopeInput): number | null {
  try {
    const payload = payloadJson(envelopeOf(input, "An envelope"), RELEASE_KEYS_PAYLOAD_TYPE, "An envelope") as { version?: unknown } | null;
    return Number.isSafeInteger(payload?.version) && (payload!.version as number) >= 1 ? (payload!.version as number) : null;
  } catch (error) {
    if (error instanceof ReleaseSignatureError) return null;
    throw error;
  }
}

/** `null` when no root of this build signed it. */
function candidate(input: EnvelopeInput, roots: ReadonlyMap<string, string>, what: string): Candidate | null {
  const envelope = envelopeOf(input, what);
  if (!signedByRoot(envelope, roots)) return null;
  return { envelope, keys: validateReleaseKeysPayload(payloadJson(envelope, RELEASE_KEYS_PAYLOAD_TYPE, what)) };
}

/** A payload that does not decode is signed by nobody. */
function signedByRoot(envelope: DsseEnvelope, roots: ReadonlyMap<string, string>): boolean {
  try {
    return verifiedBy(envelope, roots) !== null;
  } catch (error) {
    if (error instanceof ReleaseSignatureError) return false;
    throw error;
  }
}

/** An accepted set this build cannot verify is dropped only where the embedded one already stands for it. */
function acceptedCandidate(input: EnvelopeInput, roots: ReadonlyMap<string, string>, embeddedVersion: number): Candidate | null {
  let found: Candidate | null = null;
  let why = "no root this build embeds signed it";
  try {
    found = candidate(input, roots, "The accepted release-keys envelope");
  } catch (error) {
    if (!(error instanceof ReleaseSignatureError)) throw error;
    why = error.message;
  }
  if (found !== null) return found;
  const version = statedKeysVersion(input);
  if (version !== null && version <= embeddedVersion) return null;
  throw invalid(
    `This build is too old for the release keys it once accepted (${version === null ? "of no readable version" : `version ${version}`}, above its own ${embeddedVersion}): ${why}`,
  );
}

function readable(input: EnvelopeInput): DsseEnvelope | null {
  try {
    return envelopeOf(input, "The attached release-keys envelope");
  } catch (error) {
    if (error instanceof ReleaseSignatureError) return null;
    throw error;
  }
}

function rootMap(roots: readonly ReleaseKey[]): Map<string, string> {
  return new Map(
    roots.map((root) => {
      if (keyIdOf(root.publicKey) !== root.keyid) throw invalid(`The root ${root.keyid} is not the SHA-256 of its public key.`);
      return [root.keyid, root.publicKey];
    }),
  );
}
