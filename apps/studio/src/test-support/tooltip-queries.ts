import { buildQueries } from "@testing-library/react";

/** Queries by a `data-tooltip` hint, the way Studio shows one: a `title` never appears in the DOM. */
export const queryAllByTooltip = (container: HTMLElement, text: string | RegExp): HTMLElement[] =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-tooltip]")).filter((element) => {
    const hint = element.getAttribute("data-tooltip")!;
    return typeof text === "string" ? hint === text : text.test(hint);
  });

export const [queryByTooltip, getAllByTooltip, getByTooltip, findAllByTooltip, findByTooltip] = buildQueries(
  queryAllByTooltip,
  (_container, text) => `Found multiple elements with the tooltip: ${String(text)}`,
  (_container, text) => `Unable to find an element with the tooltip: ${String(text)}`,
);
