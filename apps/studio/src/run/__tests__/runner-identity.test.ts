import { describe, expect, it } from "vitest";

import { runnerIdentityEligibility, type IdentityEligibilityInput } from "../runner-identity";

const ISSUER = "https://accounts.test";
const accepted: IdentityEligibilityInput = {
  audience: "https://runner.test/base",
  identity: {
    resource: "https://runner.test/base",
    authorization_servers: ["https://other.test", ISSUER],
    dpop_bound_access_tokens_required: true,
    dpop_signing_alg_values_supported: ["ES256", "EdDSA"],
  },
  issuer: ISSUER,
};

function reasonFor(change: Partial<IdentityEligibilityInput>): string {
  const answer = runnerIdentityEligibility({ ...accepted, ...change });
  if (answer.use) throw new Error("expected the identity not to be used");
  return answer.reason;
}

describe("whether a control plane's sign-in is sent to its sessions", () => {
  it("is when the advertised resource is the address Studio connects to and it trusts the sign-in's issuer", () => {
    expect(runnerIdentityEligibility(accepted)).toEqual({ use: true, resource: "https://runner.test/base" });
  });

  it("does for a control plane on the machine itself, over http", () => {
    const local = "http://127.0.0.1:7600";
    const answer = runnerIdentityEligibility({
      audience: local,
      identity: { resource: local, authorization_servers: [local] },
      issuer: local,
    });
    expect(answer).toEqual({ use: true, resource: local });
  });

  it("is not, and says why, for each condition that fails", () => {
    expect(reasonFor({ identity: undefined })).toMatch(/does not say which sign-in its sessions accept/);
    const identity = accepted.identity as Record<string, unknown>;
    expect(reasonFor({ identity: { resource: 7 } })).toMatch(/advertises a sign-in Studio cannot read/);
    expect(reasonFor({ audience: "http://runner.test/base" })).toMatch(/not a canonical https address/);
    expect(reasonFor({ audience: "https://runner.test/base/" })).toMatch(/not a canonical https address/);
    expect(reasonFor({ identity: { ...identity, resource: "https://elsewhere.test" } })).toMatch(
      /advertise \(https:\/\/elsewhere\.test\) does not match the address Studio connects to \(https:\/\/runner\.test\/base\)/,
    );
    expect(reasonFor({ identity: { ...identity, authorization_servers: ["https://other.test"] } })).toMatch(
      /does not accept its own sign-in \(https:\/\/accounts\.test\)/,
    );
    expect(reasonFor({ identity: { ...identity, dpop_signing_alg_values_supported: ["EdDSA"] } })).toMatch(/ES256/);
  });
});
