import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DeployClient } from "../../deploy/deploy-client";
import type { EnvironmentView } from "../../deploy/use-deployments";
import { EnvironmentPanel } from "./EnvironmentPanel";

afterEach(() => cleanup());

function view(overrides: Record<string, unknown>, call: (id: string, request?: unknown) => Promise<unknown>): EnvironmentView {
  const client = {
    supports: (feature: string) => ["suspend", "rollback", "targets", "variables", "logs"].includes(feature),
    call: vi.fn(call),
    requireFor: () => undefined,
  } as unknown as DeployClient;
  return {
    key: "env_1",
    controlPlane: { address: "https://cp.test", name: "Acme", client },
    project: { id: "prj_1", name: "Api" },
    stage: { id: "stg_1", name: "Production", slug: "production" },
    app: { id: "app_1" },
    environment: {
      id: "env_1",
      suspended: false,
      health: "healthy",
      replicas: 1,
      readyReplicas: 1,
      url: "https://api.example.test",
      currentDeploymentId: "dep_1",
      configurationChanged: null,
      placement: { kind: "target", targetId: "tgt_1", namespace: null, name: "this computer", provider: null },
      ...overrides,
    },
  } as unknown as EnvironmentView;
}

describe("an environment in the Deployments tab", () => {
  it("offers Resume for a suspended one and resumes it", async () => {
    const onChanged = vi.fn();
    const v = view({ suspended: true }, async (id) => {
      if (id === "getTarget") return { body: { isolated: true } };
      return { body: {} };
    });
    render(<EnvironmentPanel view={v} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(v.controlPlane.client.call).toHaveBeenCalledWith("resume", { path: { environment: "env_1" } });
  });

  it("says a suspended environment its user closed was closed by the user, with Resume", async () => {
    const v = view({ suspended: true, suspendedReason: "finished" }, async () => ({ body: { isolated: true } }));
    render(<EnvironmentPanel view={v} onChanged={() => undefined} />);
    expect(screen.getByText("closed by the user")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });

  it("says that sessions and deployments run with the user's own access on a target that is not isolated", async () => {
    const v = view({}, async () => ({ body: { isolated: false } }));
    render(<EnvironmentPanel view={v} onChanged={() => undefined} />);
    expect(await screen.findByText(/run with your own access/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  });
});
