import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HubModuleHit } from "../hub-search";
import { CheckoutFiles } from "../loader/checkout-files";
import { AddImportDialog } from "./AddImportDialog";

const localHit: HubModuleHit = {
  module: {
    ref: "./modules/console",
    version: "0.19.7",
    name: "Console",
    description: "Terminal input and output.",
    repository: "",
    license: "MIT",
  },
  score: 1,
  matchedKinds: [],
  exportedKinds: [],
  exportedResources: [],
};

vi.mock("../hub-search", async (original) => ({
  ...(await original<typeof import("../hub-search")>()),
  searchHubModules: vi.fn(async () => [localHit]),
}));

/** A checkout holding one library at `/telo/modules/console`, named `name`. */
function checkoutHolding(name: string): CheckoutFiles {
  return new CheckoutFiles("/telo", async (input, init) => {
    const path = decodeURIComponent(String(input).slice("/__telo/checkout".length));
    if (path !== "/telo/modules/console/telo.yaml") return new Response(null, { status: 404 });
    const text = `kind: Telo.Library\nmetadata:\n  name: ${name}\n  version: 0.19.7\n`;
    return new Response(init?.method === "HEAD" ? null : text, { headers: { "x-telo-entry": "file" } });
  });
}

function renderDialog(checkout: CheckoutFiles | undefined, onSubmit = vi.fn(async () => {})) {
  render(
    <AddImportDialog
      open
      onOpenChange={() => {}}
      hubUrl=""
      libraries={[]}
      existingAliases={[]}
      listVersions={async () => []}
      isCompatible={(() => true) as never}
      onSubmit={onSubmit}
      checkout={checkout}
    />,
  );
  fireEvent.change(screen.getByLabelText("Search modules"), { target: { value: "console" } });
  return onSubmit;
}

afterEach(cleanup);

describe("AddImportDialog", () => {
  it("labels the search box and announces the chosen workspace library", () => {
    render(
      <AddImportDialog
        open
        onOpenChange={() => {}}
        hubUrl=""
        libraries={[{ name: "Shared", alias: "Shared", source: "./shared", filePath: "/w/shared/telo.yaml" } as never]}
        existingAliases={[]}
        listVersions={async () => []}
        isCompatible={(() => true) as never}
        onSubmit={async () => {}}
      />,
    );
    expect(screen.getByLabelText("Search modules")).toBeInTheDocument();
    const row = screen.getByRole("button", { name: /Shared/ });
    expect(row).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(row);
    expect(screen.getByRole("button", { name: /Shared/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("imports a hub hit read off the hub's disk by its path in the checkout", async () => {
    const onSubmit = renderDialog(checkoutHolding("Console"));
    fireEvent.click(await screen.findByRole("button", { name: /Console/ }));
    const add = await screen.findByRole("button", { name: "Add import" });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("/telo/modules/console", "Console"));
  });

  it("offers no import of such a hit when the checkout holds another library there", async () => {
    renderDialog(checkoutHolding("Format"));
    fireEvent.click(await screen.findByRole("button", { name: /Console/ }));
    expect(
      await screen.findByText(
        "No library named Console at /telo/modules/console in the checkout this Studio is served from.",
      ),
    ).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Add import" })).toBeDisabled();
  });

  it("offers no import of such a hit without a checkout", async () => {
    renderDialog(undefined);
    fireEvent.click(await screen.findByRole("button", { name: /Console/ }));
    expect(await screen.findByText(/The hub read this module from files on its own disk/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add import" })).toBeDisabled();
  });
});
