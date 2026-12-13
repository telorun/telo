import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StructuredModelNotice } from "./StructuredModelNotice";

afterEach(cleanup);

describe("StructuredModelNotice", () => {
  it("names the version that predates structured editing and opens the source view", () => {
    const onOpenSource = vi.fn();
    render(<StructuredModelNotice status={{ state: "unsupported", version: "0.101.0" }} onOpenSource={onOpenSource} />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Telo 0.101.0 predates structured editing — edit this module in the source view.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Open source view" }));
    expect(onOpenSource).toHaveBeenCalledOnce();
  });

  it("shows why the read failed and retries it", () => {
    const onRetry = vi.fn();
    render(
      <StructuredModelNotice
        status={{ state: "failed", error: "the view model of /ws/app/telo.yaml could not be read: boom" }}
        onOpenSource={() => undefined}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("could not be read: boom");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it.each(["loading", "absent"] as const)("shows a spinner while a %s module is analysed", (state) => {
    render(<StructuredModelNotice status={{ state }} onOpenSource={() => undefined} />);

    expect(screen.getByRole("status")).toHaveTextContent("Analyzing module…");
    expect(screen.getByRole("status").querySelector("svg.animate-spin")).not.toBeNull();
    expect(screen.queryByText(/not analysing/)).toBeNull();
  });

  it("sends a remote module's reader to the source view", () => {
    const onOpenSource = vi.fn();
    render(<StructuredModelNotice status={{ state: "remote" }} onOpenSource={onOpenSource} />);

    expect(screen.getByText(/A remote module has no graph here/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open source view" }));
    expect(onOpenSource).toHaveBeenCalledOnce();
  });
});
