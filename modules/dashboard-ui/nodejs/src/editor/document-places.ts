/** Where something stands in a document. */
export type Path = readonly (string | number)[];

export const samePath = (one: Path, other: Path): boolean => one.length === other.length && one.every((step, index) => step === other[index]);

/** Whether a path is a place or beneath it. */
const within = (path: Path, place: Path): boolean => path.length >= place.length && place.every((step, at) => path[at] === step);

/** Where an item stands once another was put into a list before `index`. */
export function shifted(item: Path, list: Path, index: number): Path {
  if (item.length <= list.length || !within(item, list)) return item;
  const step = Number(item[list.length]);
  return step < index ? item : [...item.slice(0, list.length), step + 1, ...item.slice(list.length + 1)];
}

/** Where an item stands once the one at `removed` is gone. */
function closedUp(item: Path, removed: Path): Path {
  const [list, index] = [removed.slice(0, -1), removed.at(-1)];
  if (typeof index !== "number" || item.length <= list.length || !within(item, list)) return item;
  const step = Number(item[list.length]);
  return step <= index ? item : [...item.slice(0, list.length), step - 1, ...item.slice(list.length + 1)];
}

/** What an edit did to where things stand. What comes to stand at `at` anew is known by `root`. */
type Step =
  | { readonly did: "begin" | "insert" | "remove"; readonly at: Path; readonly root: string }
  | { readonly did: "move"; readonly from: Path; readonly at: Path };

let roots = 0;
const newRoot = (): string => `${(roots += 1)}`;
const opensUp = (at: Path): boolean => typeof at.at(-1) === "number";

/** A key for each place of a document, which stays its own while edits move it, and is found again in every other state of that document. */
export class Places {
  private constructor(
    private readonly step: Step,
    private readonly before?: Places,
  ) {}

  /** Those of a text nobody has edited yet. */
  static begin(): Places {
    return new Places({ did: "begin", at: [], root: newRoot() });
  }

  inserted(at: Path): Places {
    return new Places({ did: "insert", at, root: newRoot() }, this);
  }

  removed(at: Path): Places {
    return new Places({ did: "remove", at, root: newRoot() }, this);
  }

  /** What stood at `from` stands at `at`, before an item of a list there. What is left at `from` is still to be removed. */
  moved(from: Path, at: Path): Places {
    return new Places({ did: "move", from, at }, this);
  }

  keyOf(path: Path): string {
    let here = path;
    for (let places: Places = this; ; places = places.before!) {
      const { step } = places;
      const under = within(here, step.at);
      if (step.did === "move") here = under ? [...step.from, ...here.slice(step.at.length)] : opensUp(step.at) ? closedUp(here, step.at) : here;
      else if (step.did === "begin" || (step.did === "insert" && under) || (step.did === "remove" && under && !opensUp(step.at))) return JSON.stringify([step.root, ...here.slice(step.at.length)]);
      else if (step.did === "insert") here = closedUp(here, step.at);
      else if (opensUp(step.at)) here = shifted(here, step.at.slice(0, -1), Number(step.at.at(-1)));
    }
  }

  /** Where the place of a key stands now; undefined where it is gone. */
  placeOf(key: string): Path | undefined {
    const [root, ...rest] = JSON.parse(key) as [string, ...Path];
    const steps: Step[] = [];
    for (let places: Places | undefined = this; places; places = places.before) steps.unshift(places.step);
    let here: Path | undefined;
    for (const step of steps) {
      if (step.did !== "move" && step.root === root) here = [...step.at, ...rest];
      else if (!here || step.did === "begin") continue;
      else if (step.did === "move" && within(here, step.from)) here = [...step.at, ...here.slice(step.from.length)];
      else if (step.did === "remove") here = within(here, step.at) ? undefined : closedUp(here, step.at);
      else if (opensUp(step.at)) here = shifted(here, step.at.slice(0, -1), Number(step.at.at(-1)));
      else if (within(here, step.at)) here = undefined;
    }
    return here;
  }
}
