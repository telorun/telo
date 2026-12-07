import type { RunnerTerms } from "./types";

export interface TermsGateInput {
  /** The session's phase and the terms it waits on. */
  session: { phase: string; terms: RunnerTerms | null; controlPlaneKey: string } | null;
  /** The open workspace's control plane (its binding key). */
  controlPlaneKey: string | null;
  /** The control plane whose terms the user last declined, until they act again. */
  declinedKey: string | null;
}

/**
 * The terms to put before the user, or none: only the session of the open
 * workspace's control plane asks, and one whose terms were declined is not
 * asked again until the user acts (Run, or choosing it again, which is a new
 * session).
 */
export function termsGateToShow({ session, controlPlaneKey, declinedKey }: TermsGateInput): RunnerTerms | null {
  if (!session || session.phase !== "terms" || !session.terms) return null;
  if (session.controlPlaneKey !== controlPlaneKey) return null;
  if (session.controlPlaneKey === declinedKey) return null;
  return session.terms;
}
