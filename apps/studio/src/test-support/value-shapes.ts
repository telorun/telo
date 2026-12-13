import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { getAllByTooltip } from "./tooltip-queries";

export interface OpenedShapes {
  /** The shape's menu item, by the label its entry shows. */
  item: (label: string) => HTMLElement;
  /** Whether the menu marks that shape as the one the value is written as. */
  chosen: (label: string) => boolean;
}

/** Opens a field's "How this value is written" menu and its `value` submenu, where a union's shapes are chosen. */
export async function openShapes(user: UserEvent, at = 0): Promise<OpenedShapes> {
  await user.click(getAllByTooltip(document.body, "How this value is written")[at]!);
  const submenu = await screen.findByRole("menuitem", { name: /^value/ });
  submenu.focus();
  await user.keyboard("{ArrowRight}");
  const menus = await screen.findAllByRole("menu");
  const shapes = menus[menus.length - 1]!;
  const item = (label: string) => within(shapes).getByRole("menuitem", { name: new RegExp(`^${label}`) });
  return { item, chosen: (label) => item(label).querySelector("svg") !== null };
}
