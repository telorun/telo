/** The members of a node holding the nodes it always shows: not what stands in for them (`loading`, `failure`, an answer, an empty notice) nor a template drawn per record. */
const SHOWN_MEMBERS = ["children", "content", "start", "center", "end", "header"];

type Held = Record<string, unknown>;

const isHeld = (value: unknown): value is Held => value !== null && typeof value === "object" && !Array.isArray(value);

const isTitle = (node: Held): boolean => node.type === "text" && [node.style].flat().includes("title");

/**
 * Whether a delivered tree writes a title of its own: a text of style `title`
 * anywhere it would show, in every tab and under any `visible`. A node a
 * fragment answers later is not in the tree.
 */
export function writesTitle(tree: unknown): boolean {
  if (Array.isArray(tree)) return tree.some(writesTitle);
  if (!isHeld(tree)) return false;
  if (isTitle(tree)) return true;
  if (SHOWN_MEMBERS.some((member) => writesTitle(tree[member]))) return true;
  const listed = (member: unknown, under: string) => Array.isArray(member) && member.some((each) => isHeld(each) && writesTitle(each[under]));
  return listed(tree.tabs, "children") || listed(tree.cells, "content") || (isHeld(tree.aside) && writesTitle(tree.aside.content));
}

/** Whether an element inside `root` is on show: nothing from it up to `root` hides it, and no surface of its own holds it. */
function drawnWithin(element: HTMLElement, root: HTMLElement): boolean {
  for (let at: HTMLElement | null = element; at !== null && at !== root; at = at.parentElement) {
    if (at.hidden || at.style.display === "none" || at.getAttribute("data-telo-part") === "surface") return false;
  }
  return true;
}

/** The first title drawn in a body, in document order: a text of style `title` is drawn as the page's one level of heading. */
export const drawnTitle = (body: HTMLElement): HTMLElement | undefined =>
  [...body.querySelectorAll<HTMLElement>('h1[data-telo-part="text"]')].find((title) => drawnWithin(title, body));
