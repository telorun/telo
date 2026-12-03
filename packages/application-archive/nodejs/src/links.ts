import { ArchiveBounds } from "./bounds.js";
import { malformed, tooLarge } from "./errors.js";
import { foldPath, utf8 } from "./paths.js";

/** The links of a tree, path to target, their text held to its bound. */
export class LinkTargets {
  private readonly targets = new Map<string, string>();
  private bytes = 0;

  constructor(private readonly bounds: ArchiveBounds) {}

  add(path: string, target: string): void {
    this.bytes += utf8(path).length + utf8(target).length;
    if (this.bytes > this.bounds.maxLinkBytes) {
      throw tooLarge("too-much-link-text", `The archive's link paths and targets hold more than ${this.bounds.maxLinkBytes} bytes.`);
    }
    this.targets.set(path, target);
  }

  checkConfinement(): void {
    checkLinkConfinement(this.targets);
  }
}

/**
 * Holds every link to the tree: a target may climb with `..` but never above the root, and a walk
 * through its target never crosses another link, so no consumer that follows one can leave the tree.
 * `links` maps each link's path to its target text.
 */
function checkLinkConfinement(links: ReadonlyMap<string, string>): void {
  const linkPaths = new Set<string>();
  for (const path of links.keys()) linkPaths.add(foldPath(path));
  for (const [path, target] of links) {
    const stack = path.split("/").slice(0, -1);
    const segments = target.split("/");
    segments.forEach((segment, i) => {
      if (segment === "..") {
        if (stack.length === 0) {
          throw malformed("link-escapes-tree", `The link ${JSON.stringify(path)} points above the tree.`);
        }
        stack.pop();
      } else {
        stack.push(segment);
      }
      if (i < segments.length - 1 && linkPaths.has(foldPath(stack.join("/")))) {
        throw malformed("link-through-link", `The link ${JSON.stringify(path)} points through another link.`);
      }
    });
  }
}
