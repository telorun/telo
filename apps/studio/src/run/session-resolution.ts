import type { RunnerCredentials } from "./runner-credentials";
import {
  RunnerRefusal,
  SessionGoneError,
  SessionTargetUnavailableError,
  type CreateSessionRequest,
  type RunnerConnection,
  type RunnerSession,
  type RunStatus,
  type SessionDocument,
} from "./types";

export interface SessionResolutionInput {
  connection: RunnerConnection;
  /** The session this device last held for the workspace on this control
   *  plane, if any. */
  storedSessionId: string | null;
  /** The control plane sign-in's credentials: every session is an account's. */
  credentials: RunnerCredentials;
  /** The workspace its sessions are listed under. */
  workspace: string;
  /** What a new session is created with; asked only when one is created, so
   *  finding or resuming one waits for nothing it needs. */
  create: () => Promise<Omit<CreateSessionRequest, "workspace">>;
  createOptions: { acceptedTermsVersion?: string };
  /** Whether a suspended or failed session is resumed to be found. Absent,
   *  it is; false leaves it as the control plane holds it, for a Run to
   *  resume. */
  resume?: boolean;
}

export interface ResolvedSession {
  session: RunnerSession;
  document: SessionDocument;
  /** True when this resolution created the session: it is empty and needs
   *  seeding, and holds the app set it was created with. */
  created: boolean;
}

/**
 * Find the workspace's session: the stored one, else the account's own
 * session for the workspace, else a new one. A stored id the control plane no
 * longer holds (retention removed it, or it is another account's) is passed
 * over, not an error, and a create answered `409 session_exists` is that
 * existing session. A suspended or failed session is resumed.
 */
export async function resolveSession(input: SessionResolutionInput): Promise<ResolvedSession> {
  const resume = input.resume ?? true;
  const { connection, credentials } = input;
  const found = (reached: { session: RunnerSession; document: SessionDocument }): ResolvedSession => ({
    ...reached,
    created: false,
  });

  if (input.storedSessionId) {
    const reached = await reach(connection.session(input.storedSessionId, credentials), resume);
    if (reached) return found(reached);
  }
  const [newest] = await connection.listSessions(input.workspace, credentials);
  if (newest) {
    const reached = await reach(connection.session(newest.sessionId, credentials), resume);
    if (reached) return found(reached);
  }

  const request = { workspace: input.workspace, ...(await input.create()) };
  const answer = await connection.createSession(request, { ...input.createOptions, credentials });
  const session = connection.session(answer.sessionId, credentials);
  const document = await session.read();
  return {
    session,
    document: answer.kind === "exists" ? await resumed(session, document, resume) : document,
    created: answer.kind === "created",
  };
}

/** The session, resumed when suspended or failed; null when the runner holds
 *  no such session for these credentials. */
async function reach(
  session: RunnerSession,
  resume: boolean,
): Promise<{ session: RunnerSession; document: SessionDocument } | null> {
  try {
    return { session, document: await resumed(session, await session.read(), resume) };
  } catch (err) {
    if (err instanceof SessionGoneError) return null;
    throw err;
  }
}

/** The session as it is once a suspended or failed one has been asked back. */
async function resumed(
  session: RunnerSession,
  document: SessionDocument,
  resume: boolean,
): Promise<SessionDocument> {
  if (!resume) return document;
  if (!isDown(document.status)) return document;
  return { ...document, status: await resumeSession(session) };
}

function isDown(status: RunStatus): boolean {
  return status.kind === "suspended" || status.kind === "failed";
}

/** Resume a session, answering its status once asked back. A `409
 *  not_suspended` is a session another request resumed: it is starting or
 *  running, as its document says. One whose target no longer takes sessions is
 *  `SessionTargetUnavailableError`, carrying it so it can be started anew. */
export async function resumeSession(session: RunnerSession): Promise<RunStatus> {
  try {
    await session.resume();
    return { kind: "starting" };
  } catch (err) {
    if (err instanceof RunnerRefusal && err.code === "not_suspended") {
      const { status } = await session.read();
      // The refusal is the runner's word that it is not suspended.
      return isDown(status) ? { kind: "starting" } : status;
    }
    if (err instanceof RunnerRefusal && err.code === "session_target_unavailable") {
      throw new SessionTargetUnavailableError(session, err.message);
    }
    throw err;
  }
}
