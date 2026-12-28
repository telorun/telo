import type { SpecNode } from "./nodes.js";

/**
 * What each fragment of the page was answered, by its node: a walk over a
 * delivered document reads on from the fragment into the nodes standing for it.
 */
export class FragmentAnswers {
  private readonly answers = new WeakMap<object, readonly SpecNode[]>();
  private readonly watchers = new Set<() => void>();
  private count = 0;

  /** The nodes standing for a fragment, none where its read failed; absent until it settled. */
  of(fragment: object): readonly SpecNode[] | undefined {
    return this.answers.get(fragment);
  }

  settle(fragment: object, nodes: readonly SpecNode[]): void {
    if (this.answers.get(fragment) === nodes) return;
    this.answers.set(fragment, nodes);
    this.count += 1;
    for (const watcher of [...this.watchers]) watcher();
  }

  /** Changes with every answer. */
  readonly version = (): number => this.count;

  readonly subscribe = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  };
}
