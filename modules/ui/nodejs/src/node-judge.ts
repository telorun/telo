import type { DataValidator } from "@telorun/sdk";
import type { SpecNode } from "./composite.js";
import { filledNode } from "./fill-marking.js";
import { placedNode, type PlacementKeys } from "./node-placement.js";

/** The node standing where one could not be produced. */
export function errorNode(code: string, message: string): SpecNode {
  return { type: "error", code, message, fill: false };
}

/** Every node judged and marked, so whatever holds it does neither again. */
const settled = new WeakSet<object>();

const isSettled = (value: object): boolean => settled.has(value);

/** Stands where a judged node sits while what holds it is judged. */
const JUDGED: SpecNode = { type: "stack", children: [], press: null, fill: false };

/** `value` with every judged node in it replaced by {@link JUDGED}. */
function shellOf(value: unknown): unknown {
  if (Array.isArray(value)) {
    const members = value.map(shellOf);
    return members.some((member, index) => member !== value[index]) ? members : value;
  }
  if (value === null || typeof value !== "object") return value;
  if (isSettled(value)) return JUDGED;
  let shell: Record<string, unknown> | undefined;
  for (const [key, member] of Object.entries(value)) {
    const next = shellOf(member);
    if (next !== member) (shell ??= { ...value })[key] = next;
  }
  return shell ?? value;
}

/**
 * Holds nodes to `Ui.SpecNode`, each once: a node is judged on its own members,
 * the judged nodes it holds standing as judged, and one that is not valid is
 * replaced, itself and not its holder, by an error node.
 */
export class NodeJudge {
  constructor(
    private readonly validator: DataValidator,
    /** Told about each replacement. */
    private readonly invalid: (type: string, reason: string) => void,
  ) {}

  /** `node` judged, `fill` decided on it and on every node in it not judged yet. */
  settle(node: SpecNode): SpecNode {
    if (isSettled(node)) return node;
    const marked = filledNode(node, isSettled);
    return this.judged(marked, shellOf(marked) as SpecNode);
  }

  /** A judged node under its placement's keys, only what they change judged. */
  placed(node: SpecNode, keys: PlacementKeys): SpecNode {
    const placed = placedNode(node, keys);
    if (placed === node) return node;
    const { style, visible, fill } = node;
    const shell = placedNode({ ...JUDGED, ...(style === undefined ? {} : { style }), ...(visible === undefined ? {} : { visible }), fill }, keys);
    return this.judged(placed, shell);
  }

  /** An error node in `node`'s place, with the replacement reported. */
  refused(type: string, reason: string): SpecNode {
    this.invalid(type, reason);
    const node = errorNode("ERR_UI_NODE_INVALID", `A '${type}' node is not valid for this request: ${reason}`);
    settled.add(node);
    return node;
  }

  private judged(node: SpecNode, shell: SpecNode): SpecNode {
    try {
      this.validator.validate(shell);
    } catch (error) {
      return this.refused(String(node.type), error instanceof Error ? error.message : String(error));
    }
    settled.add(node);
    return node;
  }
}
