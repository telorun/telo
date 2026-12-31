/**
 * One module at one hub, as every command reports it (`-o json`).
 */

export type RegistrationOutcome =
  | "registered"
  | "already-registered"
  | "would-register"
  | "unpublished"
  | "unreadable"
  | "no-hub"
  | "failed"
  | "not-attempted";

export type RegistrationErrorCode =
  | "rate_limited"
  | "hub_unavailable"
  | "indexing_timeout"
  | "module_rejected"
  | "api_key_refused"
  | "hub_answer_unexpected"
  | "indexing_failed"
  | "destination_unknown"
  | "registry_unavailable";

export interface RegistrationError {
  readonly code: RegistrationErrorCode;
  readonly message: string;
  /** Whether trying again later may succeed. */
  readonly temporary: boolean;
}

/** What the hub last said about a module it knows. */
export interface RegistrationIndexing {
  readonly status: string;
  readonly latestVersion: string | null;
  readonly error: string | null;
}

/** What happened to one module at one hub. */
export interface RegistrationResult {
  readonly outcome: RegistrationOutcome;
  readonly indexing: RegistrationIndexing | null;
  readonly error: RegistrationError | null;
}

export interface Registration extends RegistrationResult {
  readonly hub: string | null;
  readonly ref: string | null;
  /** The arguments that named the module. */
  readonly given: readonly string[];
  /** The module's workspace path. */
  readonly module: string | null;
  readonly ok: boolean;
}

export function registrationOf(
  about: Pick<Registration, "hub" | "ref" | "given" | "module">,
  { outcome, indexing, error }: RegistrationResult,
): Registration {
  return {
    hub: about.hub,
    ref: about.ref,
    given: about.given,
    module: about.module,
    ok: outcome !== "failed" && outcome !== "not-attempted",
    outcome,
    indexing,
    error,
  };
}

/** What is said after a hub rejected `ref`. */
export const unreadablePackageHint = (ref: string): string =>
  `A hub reads a package as its registry serves it, usually to anyone: check that ${ref} is published and public.`;
