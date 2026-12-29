import { useMemo, useRef, useState, type ReactNode } from "react";
import { useStep } from "./control-size.js";
import { useControl } from "./effective-controls.js";
import { useHost, useHostStore } from "./host.js";
import { Nodes, type SpecNode } from "./nodes.js";
import { openValue } from "./open-address.js";
import { useClockPlace } from "./clock-site.js";
import { InSight } from "./sight.js";
import { useText, type WireText } from "./texts.js";

interface Tab {
  /** The slug of the source text the tab was written with. */
  key: string;
  text: WireText;
  children: SpecNode[];
}

/**
 * A `tabs` node: its tabs drawn by the `Tabs` control, each by its key, and
 * the chosen tab's children in its panel. A tab once chosen stays mounted, out
 * of sight while another is; one never chosen is not drawn. With an address, the chosen tab is in the page's address under
 * its name, as an open surface is: the first choice adds a history entry and
 * later ones take it; without one, it is held in memory. The first tab is
 * chosen while nothing else is.
 */
export function TabsNode({ node }: { node: SpecNode }): ReactNode {
  const store = useHostStore();
  const host = useHost();
  const text = useText();
  const Tabs = useControl("Tabs");
  const step = useStep();
  const [held, setHeld] = useState<string>();
  const tabs = node.tabs as Tab[];
  const labels = useMemo(() => tabs.map((tab) => tab.text), [tabs]);
  useClockPlace([labels]);
  const address = (node.address as { name: string } | undefined)?.name;
  const asked = address === undefined ? held : openValue(host.location.search, address);
  // An address naming no tab of this node chooses the first.
  const chosen = tabs.find((tab) => tab.key === asked) ?? tabs[0];
  // Every tab chosen while the node is drawn.
  const drawn = useRef(new Set<string>()).current;
  drawn.add(chosen.key);
  return (
    <Tabs
      size={step}
      tabs={tabs.map((tab) => ({ key: tab.key, label: text(tab.text) }))}
      value={chosen.key}
      fill={node.fill === true}
      onChange={(key) => (address === undefined ? setHeld(key) : store.open(address, key, [address]))}
    >
      {tabs
        .filter((tab) => drawn.has(tab.key))
        .map((tab) => (
          <InSight key={tab.key} shown={tab === chosen}>
            <Nodes nodes={tab.children} />
          </InSight>
        ))}
    </Tabs>
  );
}
