import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceControlPlane } from "../control-plane/workspace-control-planes";
import { ControlPlaneAccountControl } from "./ControlPlaneAccountControl";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

vi.mock("../cloud/context", () => ({ useCloud: () => ({ session: { status: "anonymous" } }) }));

afterEach(() => cleanup());

function option(change: Partial<WorkspaceControlPlane> & Pick<WorkspaceControlPlane, "key" | "name">): WorkspaceControlPlane {
  return {
    binding: { address: change.key },
    local: false,
    signedIn: false,
    session: null,
    address: change.key,
    busy: false,
    problem: null,
    ...change,
  };
}

const THIS_COMPUTER = option({ key: "local", name: "This computer", binding: { local: true }, local: true, signedIn: true });
const CLOUD = option({ key: "https://cp.telo.run", name: "Telo Cloud", signIn: () => undefined, remove: () => undefined });
const ACME = option({ key: "https://cp.acme.test", name: "Acme Corp", signedIn: true, signOut: () => undefined, remove: () => undefined });

/** Every word the element and its open menus show a person, tooltips and labels included. */
function shownWords(): string {
  const parts: string[] = [document.body.textContent ?? ""];
  for (const element of document.body.querySelectorAll("[title], [data-tooltip], [aria-label], [placeholder]")) {
    for (const name of ["title", "data-tooltip", "aria-label", "placeholder"]) parts.push(element.getAttribute(name) ?? "");
  }
  return parts.join("\n");
}

describe("the top bar's words", () => {
  it("name where a workspace runs by its name, and never say runner or control plane", async () => {
    render(
      <>
        <WorkspaceSwitcher
          current={{ kind: "folder", rootDir: "/ws/todo" }}
          alwaysOfferBrowserWorkspace={false}
          onOpenBrowserWorkspace={() => undefined}
          onOpenWorkingCopy={() => undefined}
          onOpenFolder={() => undefined}
          onClose={() => undefined}
          runOn={{
            current: "https://cp.acme.test",
            options: [THIS_COMPUTER, CLOUD, ACME],
            onChoose: () => undefined,
            onAddServer: () => undefined,
            agent: { on: true, onChange: () => undefined },
          }}
          resume={{ auto: true, onChange: () => undefined }}
        />
        <ControlPlaneAccountControl controlPlane={CLOUD} problem={null} />
      </>,
    );
    expect(screen.getByRole("button", { name: "Sign In" })).toHaveAttribute("data-tooltip", "Sign in to Telo Cloud");

    await userEvent.click(screen.getByRole("button", { name: /todo/ }));
    await screen.findByText("Run on");
    const items = [...document.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);
    expect(items).toEqual(expect.arrayContaining(["This computer", "Telo Cloud", "Acme Corp", "Add server…", "Edit only", "Agent"]));
    await userEvent.hover(screen.getByRole("menuitem", { name: "Telo Cloud" }));
    expect(await screen.findByRole("menuitem", { name: "Sign In" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Remove from Studio" })).toBeInTheDocument();

    const words = shownWords();
    expect(words).toContain("Run on");
    expect(words).not.toMatch(/runner|control plane/i);
  });

  it("are the account menu of a signed-in workspace's server: its name and Sign out", async () => {
    render(<ControlPlaneAccountControl controlPlane={ACME} problem={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Acme Corp account" }));
    expect(await screen.findByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
    expect(shownWords()).not.toMatch(/runner|control plane/i);
  });

  it("carry the agent's notice on the Agent toggle, so it shows with the panel closed", async () => {
    const sentence = "The agent could not start: no docker. It is tried again automatically. Your apps keep running without it.";
    render(
      <WorkspaceSwitcher
        current={{ kind: "folder", rootDir: "/ws/todo" }}
        alwaysOfferBrowserWorkspace={false}
        onOpenBrowserWorkspace={() => undefined}
        onOpenWorkingCopy={() => undefined}
        onOpenFolder={() => undefined}
        onClose={() => undefined}
        runOn={{
          current: "https://cp.acme.test",
          options: [THIS_COMPUTER, CLOUD, ACME],
          onChoose: () => undefined,
          agent: { on: true, onChange: () => undefined, warning: sentence },
        }}
        resume={{ auto: true, onChange: () => undefined }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /todo/ }));
    const toggle = await screen.findByRole("menuitemcheckbox", { name: /Agent/ });
    expect(toggle).toHaveAttribute("data-tooltip", sentence);
    expect(within(toggle).getByLabelText("The agent is unavailable")).toBeInTheDocument();
    expect(shownWords()).not.toMatch(/runner|control plane/i);
  });
});
