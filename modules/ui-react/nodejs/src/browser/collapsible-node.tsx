import { useContext, useId, useState, type ReactNode } from "react";
import { fillAttribute } from "./bindings.js";
import { useStep } from "./control-size.js";
import { useClockPlace } from "./clock-site.js";
import { useControl } from "./effective-controls.js";
import { Nodes, type SpecNode } from "./nodes.js";
import { VisibleContext } from "./renderer-context.js";
import { useTextNode } from "./value-error.js";

/**
 * Content under a title that folds it. It is mounted when it is first opened,
 * so what starts folded reads nothing until then; folded again it stays
 * mounted, out of sight, and starts no request until it is opened.
 */
export function CollapsibleNode({ node }: { node: SpecNode }): ReactNode {
  const id = useId();
  const step = useStep();
  const Icon = useControl("Icon");
  const textNode = useTextNode();
  useClockPlace([node.text]);
  const visible = useContext(VisibleContext);
  const [open, setOpen] = useState(node.open === true);
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return (
    <div data-telo-part="collapsible" data-state={open ? "open" : "closed"} data-fill={open ? fillAttribute(node) : undefined}>
      <h3 data-telo-part="collapsible-heading">
        <button data-telo-part="collapsible-toggle" data-size={step} type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          <Icon name={open ? "collapse" : "expand"} />
          {textNode(node.text)}
        </button>
      </h3>
      <div data-telo-part="collapsible-content" id={id} hidden={!open}>
        {opened && (
          <VisibleContext.Provider value={visible && open}>
            <Nodes nodes={node.children as SpecNode[]} />
          </VisibleContext.Provider>
        )}
      </div>
    </div>
  );
}
