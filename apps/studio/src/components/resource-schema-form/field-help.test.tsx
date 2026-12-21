// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FieldHelp } from "./field-help";

const icon = () => screen.getByRole("button", { name: "About Port" });
const shown = () => screen.queryByText("Where to listen.");

describe("a field's description", () => {
  afterEach(cleanup);

  it("shows while the pointer is over its icon", async () => {
    render(<FieldHelp text="Where to listen." label="Port" />);
    fireEvent.pointerOver(icon());
    expect(shown()).not.toBeNull();

    fireEvent.pointerOut(icon());
    await waitFor(() => expect(shown()).toBeNull());
  });

  it("stays once clicked, until clicked again", () => {
    render(<FieldHelp text="Where to listen." label="Port" />);
    fireEvent.pointerOver(icon());
    fireEvent.click(icon());
    fireEvent.pointerOut(icon());
    expect(shown()).not.toBeNull();

    fireEvent.click(icon());
    expect(shown()).toBeNull();
  });

  it("opens on a click with no hover", () => {
    render(<FieldHelp text="Where to listen." label="Port" />);
    fireEvent.click(icon());
    expect(shown()).not.toBeNull();
  });
});
