import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption, optionNames } from "../../test-support/choice-select";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JsonSchemaField } from "./json-schema-field";

afterEach(cleanup);

async function openProperty(value: Record<string, unknown>) {
  const onValueChange = vi.fn();
  render(<JsonSchemaField value={value} onValueChange={onValueChange} onBlur={() => undefined} />);
  await userEvent.click(screen.getAllByRole("button")[0]);
  return onValueChange;
}

describe("a string property's format", () => {
  const schema = (property: Record<string, unknown>) => ({
    type: "object",
    properties: { birthdate: { type: "string", ...property } },
  });

  it("is chosen from the formats the runtime checks and written beside the other keys", async () => {
    const onValueChange = await openProperty(schema({ "x-extra": 1 }));
    const select = screen.getByRole("combobox", { name: "format" });
    expect(await optionNames(select)).toEqual(
      expect.arrayContaining(["(none)", "date", "date-time", "email", "uuid", "regex", "time-zone"]),
    );
    await chooseOption(select, "date");
    expect(onValueChange).toHaveBeenCalledWith(
      schema({ "x-extra": 1, format: "date" }),
    );
  });

  it("keeps a format the list lacks selected, and removing it deletes the key", async () => {
    const onValueChange = await openProperty(schema({ format: "acme-code" }));
    const select = screen.getByRole("combobox", { name: "format" });
    expect(select).toHaveTextContent("acme-code");
    await chooseOption(select, "(none)");
    expect(onValueChange).toHaveBeenCalledWith(schema({}));
  });
});
