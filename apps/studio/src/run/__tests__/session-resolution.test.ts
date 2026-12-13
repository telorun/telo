import { describe, expect, it } from "vitest";

import type { RunnerCredentials } from "../runner-credentials";
import { resolveSession } from "../session-resolution";
import { RunnerRefusal, type RunnerConnection, type RunnerSession, type SessionDocument } from "../types";
import { FakeRunner, app } from "./fake-runner";

function document(id: string, status: SessionDocument["status"]): SessionDocument {
  return { sessionId: id, workspace: "w", status, agent: null, config: {}, apps: [], createdAt: "2026-01-01T00:00:00Z", lastActiveAt: "2026-01-01T00:00:00Z", suspendedAt: null };
}

const identity: RunnerCredentials = { headers: async () => ({ authorization: "DPoP at", dpop: "proof" }) };

/** A connection whose create answers `exists` for `s-existing`, whose identity
 *  owns nothing else, and whose sessions answer reads as given. */
function connection(read: (id: string) => Promise<SessionDocument>) {
  const resumed: string[] = [];
  const conn: RunnerConnection = {
    baseUrl: "https://runner.test",
    audience: "https://runner.test",
    createSession: async () => ({ kind: "exists", sessionId: "s-existing" }),
    capabilities: async () => null,
    listSessions: async () => [],
    session: (id) =>
      ({
        id,
        read: () => read(id),
        resume: async () => {
          resumed.push(id);
        },
      }) as unknown as RunnerSession,
  };
  return { conn, resumed };
}

const input = {
  workspace: "w",
  create: async () => ({ apps: [] }),
  createOptions: {},
};

describe("resolving a workspace's session", () => {
  it("takes the existing session a create answers with, resuming it when suspended", async () => {
    const { conn, resumed } = connection(async (id) => document(id, { kind: "suspended" }));
    const resolved = await resolveSession({ ...input, connection: conn, storedSessionId: null, credentials: identity });
    expect(resolved.session.id).toBe("s-existing");
    expect(resolved.created).toBe(false);
    expect(resumed).toEqual(["s-existing"]);
  });

  it("reports a stored session the runner refuses for another reason, instead of replacing it", async () => {
    const { conn } = connection(async () => {
      throw new RunnerRefusal(503, "identity_provider_unavailable", "the issuer cannot be reached");
    });
    await expect(
      resolveSession({ ...input, connection: conn, storedSessionId: "s1", credentials: identity }),
    ).rejects.toThrow("the issuer cannot be reached");
  });

  it("with no stored session, finds the account's session by listing before creating one", async () => {
    const runner = new FakeRunner();
    const created = await runner.connection.createSession({ workspace: "w", apps: [app("api")] }, { credentials: identity });
    const resolved = await resolveSession({ ...input, connection: runner.connection, storedSessionId: null, credentials: identity });
    expect(resolved.created).toBe(false);
    expect(resolved.session.id).toBe(created.sessionId);
    expect(runner.creates).toHaveLength(1);
  });
});
