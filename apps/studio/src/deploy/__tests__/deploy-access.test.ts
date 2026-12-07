import { describe, expect, it } from "vitest";

import type { WorkspaceIdentity } from "../../run/workspace-session";
import { deployHostsOf, keepListed, readDeployAccess, type DeployControlPlane } from "../control-planes";
import { DeployClient } from "../deploy-client";

const identity: WorkspaceIdentity = { issuer: "https://cp.test", credentials: () => ({ headers: async () => ({}) }) };

/** A control plane answering `getAccess` with `answer`. */
function controlPlane(name: string, answer: Response): DeployControlPlane {
  const address = `https://${name.toLowerCase()}.test`;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    expect(String(input)).toBe(`${address}/v1/access`);
    return answer;
  }) as typeof fetch;
  return {
    address,
    name,
    client: new DeployClient(
      { address, name, api: { url: `${address}/v1/`, features: [], versionTypes: ["source"] } },
      { headers: async () => ({ authorization: "DPoP token" }) },
      fetchImpl,
      async () => undefined,
    ),
  };
}

function access(role: string | null, projects: string[] | null = null, stages: string[] | null = null): Response {
  return new Response(JSON.stringify({ principal: { kind: "account", id: "a", name: null }, role, projects, stages, expiresAt: null }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("where Deploy to… offers to deploy", () => {
  it("is only where getAccess lets the caller deploy; one that runs apps only says so, and a refusal is shown", async () => {
    const hosts = [
      controlPlane("Acme", access("deployer")),
      controlPlane("Corp", access(null)),
      controlPlane("Trial", access("viewer")),
      controlPlane("Nowhere", access("admin", [])),
      controlPlane("Broken", new Response(JSON.stringify({ type: "about:blank", title: "", status: 500, code: "internal_error", detail: "boom" }), { status: 500, headers: { "content-type": "application/problem+json" } })),
    ];
    const verdicts = new Map(await Promise.all(hosts.map(async (host) => [host, await readDeployAccess(host, identity)] as const)));

    const withCloud = deployHostsOf(hosts, verdicts, true);
    expect(withCloud.controlPlanes.map((host) => host.name)).toEqual(["Acme", "Corp"]);
    expect(withCloud.withoutAccess.map((host) => host.words)).toEqual([
      "Trial runs your apps while you try them. To deploy one, use Telo Cloud.",
      "Nowhere runs your apps while you try them. To deploy one, use Telo Cloud.",
    ]);
    expect(withCloud.failures).toEqual([expect.stringMatching(/^Broken: .*internal_error/)]);
    expect(deployHostsOf(hosts, verdicts, false).withoutAccess[0]?.words).toBe("Trial runs your apps while you try them.");
    expect(deployHostsOf(hosts, new Map(), true)).toMatchObject({ controlPlanes: [], checking: true });
  });
});

describe("the access verdicts held for the listed control planes", () => {
  it("drop the entries of a control plane object no longer listed", () => {
    const stale = controlPlane("Acme", access("deployer"));
    const rebuilt = { ...stale };
    const verdicts = new Map([[stale, { kind: "none" as const }]]);
    expect([...keepListed(verdicts, [rebuilt]).keys()]).toEqual([]);
    expect([...keepListed(verdicts, [stale, rebuilt]).keys()]).toEqual([stale]);
  });
});
