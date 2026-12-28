import type { SpecNode } from "./nodes.js";

/** Where the application serves each page and router by the `<Module>.<name>` it is declared under, as its document says; null for a name several of them have. */
export type PageAddresses = Readonly<Record<string, string | null>>;

type Plain = Record<string, unknown>;

const isPlain = (value: unknown): value is Plain => value !== null && typeof value === "object" && !Array.isArray(value);

/** Thrown at a link naming no one page of the map, and caught at the nearest node or navigation entry. */
class UnroutedLink extends Error {}

const OMIT = Symbol("omit");

const isNode = (value: Plain) => typeof value.type === "string" && typeof value.fill === "boolean";

/** A navigation entry: keyed, tagged `page`, `link` or `group`, and no node. */
const isEntry = (value: Plain) => typeof value.key === "string" && ["page", "link", "group"].includes(value.type as string) && !("fill" in value);

const labelOf = (value: Plain): string | undefined => {
  const text = isPlain(value.text) ? value.text.text : value.text;
  return typeof text === "string" ? text : undefined;
};

/** The words of a refused link: the page it names, and what gives it an address. */
const refusal = (label: string | undefined, page: string, shared: boolean): string =>
  `${label === undefined ? "a link" : `the link '${label}'`} names ${page}, ${
    shared
      ? "a name several pages or routers of the application have. Give each a name of its own, or write the address in the link."
      : "which is in none of the application's routers. Add the page to one."
  }`;

/**
 * A node answered after the page was delivered with every link naming a page —
 * a `path` that is `{ page: "<Module>.<name>" }` — replaced by the address the
 * application serves it at. A link naming none becomes the error where it
 * stands in a node, and is left out of a navigation with a group it empties.
 */
export function addressedNode(node: SpecNode, addresses: PageAddresses): SpecNode {
  const addressOf = (named: Plain, label: string | undefined): string => {
    const page = named.page as string;
    const address = Object.hasOwn(addresses, page) ? addresses[page] : undefined;
    if (address == null) throw new UnroutedLink(refusal(label, page, address === null));
    return address;
  };
  const names = (value: unknown): value is Plain => isPlain(value) && typeof value.page === "string";

  const walkMembers = (record: Plain, label: string | undefined): Plain =>
    Object.fromEntries(Object.entries(record).map(([key, member]) => [key, key === "path" && names(member) ? { value: addressOf(member, label) } : walk(member, label)]));

  /** What stands at a link with no address, `drawn` saying what: the message is one line of the console too. */
  const refused = (read: () => unknown, drawn: (message: string) => unknown): unknown => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof UnroutedLink)) throw error;
      console.error(`ERR_UI_PAGE_UNROUTED: ${error.message}`);
      return drawn(error.message);
    }
  };

  const walk = (value: unknown, outer: string | undefined): unknown => {
    if (Array.isArray(value)) return value.map((member) => walk(member, outer)).filter((member) => member !== OMIT);
    // A literal is data, whatever it looks like.
    if (!isPlain(value) || (Object.keys(value).length === 1 && "value" in value)) return value;
    // The members of a body template are the request's own names.
    if (Object.keys(value).length === 1 && isPlain(value.map)) return { map: Object.fromEntries(Object.entries(value.map).map(([name, entry]) => [name, walk(entry, outer)])) };
    if (isEntry(value)) {
      const label = labelOf(value) ?? outer;
      return refused(
        () => {
          if (value.type === "page" && names(value.path)) return { ...value, path: addressOf(value.path, label) };
          if (value.type !== "group" || !Array.isArray(value.items)) return walkMembers(value, label);
          const items = walk(value.items, label) as unknown[];
          return items.length === 0 && value.items.length > 0 ? OMIT : { ...value, items };
        },
        () => OMIT,
      );
    }
    if (isNode(value)) {
      const label = labelOf(value) ?? outer;
      return refused(
        () => walkMembers(value, label),
        (message) => ({ type: "error", code: "ERR_UI_PAGE_UNROUTED", message, fill: false }),
      );
    }
    return walkMembers(value, outer);
  };
  return walk(node, undefined) as SpecNode;
}
