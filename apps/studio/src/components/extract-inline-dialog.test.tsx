import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ExtractInlineDialog } from "./ExtractInlineDialog";

afterEach(cleanup);

describe("the dialog naming an extracted declaration", () => {
  it("says which site the name also fills", () => {
    render(
      <ExtractInlineDialog
        open
        onOpenChange={() => undefined}
        kind="Acme.Server"
        taken={[]}
        also="It is also added to Targets."
        onExtract={() => undefined}
      />,
    );
    expect(
      screen.getByText(
        "The declaration moves to its own document and the slot becomes a reference to it. It is also added to Targets.",
      ),
    ).toBeTruthy();
  });
});

describe("the name the dialog proposes", () => {
  const proposed = (taken: string[], kind = "Ui.DesignTokens", capability = "Telo.Provider") => {
    cleanup();
    render(
      <ExtractInlineDialog
        open
        onOpenChange={() => undefined}
        kind={kind}
        capability={capability}
        taken={taken}
        onExtract={() => undefined}
      />,
    );
    return (screen.getByRole("textbox") as HTMLInputElement).value;
  };

  it("is the kind's name in resource form, then the first free numeric suffix", () => {
    expect(proposed([])).toBe("designTokens");
    expect(proposed(["designTokens"])).toBe("designTokens1");
    expect(proposed(["designTokens", "designTokens1"])).toBe("designTokens2");
  });

  it("is PascalCase for a Telo.Type kind, with the same suffixes", () => {
    expect(proposed([], "Telo.JsonSchema", "Telo.Type")).toBe("JsonSchema");
    expect(proposed(["JsonSchema"], "Telo.JsonSchema", "Telo.Type")).toBe("JsonSchema1");
  });

  it.each([
    ["Ui.DesignTokens", "Telo.Provider", "designTokens"],
    ["Telo.JsonSchema", "Telo.Type", "JsonSchema"],
  ])("extracts %s on one click", (kind, capability, expected) => {
    const names: string[] = [];
    render(
      <ExtractInlineDialog
        open
        onOpenChange={() => undefined}
        kind={kind}
        capability={capability}
        taken={[]}
        onExtract={(name) => names.push(name)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Extract" }));
    expect(names).toEqual([expected]);
  });
});
