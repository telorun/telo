import { describe, expect, it } from "vitest";
import { termsGateToShow } from "../terms-gate";

const terms = { version: "1", title: "Terms", body: "b" } as never;
const session = (controlPlaneKey: string, phase = "terms") => ({ phase, terms, controlPlaneKey });
const HOSTED = "https://cp.acme.test";

describe("termsGateToShow", () => {
  it("asks for the open workspace's control plane's own session", () => {
    expect(termsGateToShow({ session: session(HOSTED), controlPlaneKey: HOSTED, declinedKey: null })).toBe(terms);
  });
  it("drops the terms of a control plane the workspace is no longer on", () => {
    expect(termsGateToShow({ session: session(HOSTED), controlPlaneKey: "local", declinedKey: null })).toBeNull();
  });
  it("does not ask again for a control plane the user declined", () => {
    expect(termsGateToShow({ session: session(HOSTED), controlPlaneKey: HOSTED, declinedKey: HOSTED })).toBeNull();
  });
  it("asks nothing outside the terms phase", () => {
    expect(termsGateToShow({ session: session(HOSTED, "live"), controlPlaneKey: HOSTED, declinedKey: null })).toBeNull();
  });
});
