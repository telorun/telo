import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { PageControlPlane } from "../context";
import type { DesktopControlPlanes } from "../use-desktop-control-planes";
import { useWorkspaceControlPlanes } from "../workspace-control-planes";

const ADDRESS = "https://cp.acme.test";

/** A promise a test resolves from inside the stub that ends the sequence. */
function deferred() {
  let done!: () => void;
  const finished = new Promise<void>((resolve) => (done = resolve));
  return { finished, done };
}

const page = (over: Partial<PageControlPlane>): PageControlPlane => ({
  state: {
    status: "ready",
    controlPlane: { address: ADDRESS, name: "Acme" } as never,
    signedIn: true,
    busy: false,
    problem: null,
  },
  identity: null,
  signIn: () => undefined,
  signOut: () => undefined,
  desktop: null,
  ...over,
});

describe("leaving a control plane", () => {
  it("suspends the session on it before the sign-in is revoked", async () => {
    const order: string[] = [];
    const end = deferred();
    const control = page({
      signOut: () => {
        order.push("revoke");
        end.done();
      },
    });
    const beforeSignOut = async (key: string) => {
      await Promise.resolve();
      order.push(`suspend ${key}`);
    };
    const { result } = renderHook(() => useWorkspaceControlPlanes(control, { address: ADDRESS }, beforeSignOut));

    result.current.options[0]!.signOut!();
    expect(order).toEqual([]);
    await end.finished;
    expect(order).toEqual([`suspend ${ADDRESS}`, "revoke"]);
  });

  it("suspends the session on it before the shell removes it, which signs out first", async () => {
    const order: string[] = [];
    const end = deferred();
    const desktop = {
      entries: [{ address: ADDRESS, title: "Acme", ca: null, signedIn: true, status: "discovering" }],
      localAddress: null,
      local: { key: "local", name: "This computer" },
      problem: null,
      add: () => undefined,
      signOut: () => undefined,
      remove: (address: string) => {
        order.push(`remove ${address}`);
        end.done();
      },
      removeLocalData: async () => undefined,
    } as unknown as DesktopControlPlanes;
    const beforeSignOut = async (key: string) => {
      await Promise.resolve();
      order.push(`suspend ${key}`);
    };
    const { result } = renderHook(() =>
      useWorkspaceControlPlanes(page({ desktop }), { address: ADDRESS }, beforeSignOut),
    );

    result.current.options.find((option) => option.key === ADDRESS)!.remove!();
    expect(order).toEqual([]);
    await end.finished;
    expect(order).toEqual([`suspend ${ADDRESS}`, `remove ${ADDRESS}`]);
  });
});
