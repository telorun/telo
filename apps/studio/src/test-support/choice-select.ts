import { fireEvent, screen } from "@testing-library/react";

/** Opens a Radix select the way a keyboard does; jsdom has no pointer capture for a click. */
export function openChoices(trigger: HTMLElement): void {
  fireEvent.keyDown(trigger, { key: "Enter" });
}

/** Picks the option named `name` from the select `trigger` opens. */
export async function chooseOption(trigger: HTMLElement, name: string | RegExp): Promise<void> {
  openChoices(trigger);
  fireEvent.click(await screen.findByRole("option", { name }));
}

/** The names of the options a select offers, in order; leaves it closed. */
export async function optionNames(trigger: HTMLElement): Promise<string[]> {
  openChoices(trigger);
  const names = (await screen.findAllByRole("option")).map((option) => option.textContent ?? "");
  fireEvent.keyDown(document.activeElement ?? trigger, { key: "Escape" });
  return names;
}
