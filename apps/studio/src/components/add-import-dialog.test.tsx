import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AddImportDialog } from "./AddImportDialog";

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
});
