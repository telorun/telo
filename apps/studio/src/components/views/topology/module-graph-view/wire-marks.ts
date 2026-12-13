/**
 * What a wire in hand shows on the canvas: the canvas says a wire is being
 * pulled, and each box says whether it takes that wire. The marks are set
 * once, as the wire is picked up, from the check that accepts or refuses the
 * drop, and styled in `globals.css`. A card is drawn inside the box holding
 * it, so it follows that box's verdict (`holderOf`) and is never outlined as a
 * target of its own.
 */
export function markWiring(
  canvas: HTMLElement,
  from: string,
  takes: (id: string) => boolean,
  holderOf: (id: string) => string = (id) => id,
): void {
  canvas.setAttribute("data-wiring", "");
  for (const element of canvas.querySelectorAll<HTMLElement>(".react-flow__node")) {
    const id = element.dataset.id;
    if (!id) {
      element.setAttribute("data-wire-invalid", "");
      continue;
    }
    const holder = holderOf(id);
    const valid = holder !== from && takes(holder);
    if (holder !== id) {
      if (!valid) element.setAttribute("data-wire-invalid", "");
      continue;
    }
    element.setAttribute(valid ? "data-wire-valid" : "data-wire-invalid", "");
  }
}

export function clearWiring(canvas: HTMLElement): void {
  canvas.removeAttribute("data-wiring");
  for (const element of canvas.querySelectorAll(".react-flow__node")) {
    element.removeAttribute("data-wire-valid");
    element.removeAttribute("data-wire-invalid");
  }
}
