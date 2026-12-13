import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WireMenu } from "./WireMenu";

afterEach(cleanup);

const noop = () => {};
const menu = (props: Partial<Parameters<typeof WireMenu>[0]>) =>
  render(
    <WireMenu at={{ x: 0, y: 0 }} candidates={[]} createKinds={[]} onPick={noop} onCancel={noop} {...props} />,
  );

/** The rule under the pinned items, which only means something with items below it. */
const rule = () => document.querySelector("[role=menu] > div.border-b");

describe("the wire menu's divider", () => {
  it("is drawn when a list of existing names follows the pinned items", () => {
    menu({ candidates: ["db"], createKinds: ["Sql.Connection"], onCreateNew: noop });
    expect(screen.getByText("db")).toBeTruthy();
    expect(rule()).not.toBeNull();
  });

  it("is dropped when nothing follows Empty and Create new", () => {
    menu({ createKinds: ["Sql.Connection"], onCreateNew: noop, newEntries: ["Empty"], onAddEntry: noop });
    expect(screen.getByText("Empty")).toBeTruthy();
    expect(rule()).toBeNull();
  });
});
