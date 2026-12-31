import { lazy, Suspense, useContext, useEffect, useMemo, type ReactNode } from "react";
import { styleAttribute, type Style } from "../bindings.js";
import { clockBindings, outcomeKey, useClockSite } from "../clock-site.js";
import { evaluate, type Binding } from "../delegated.js";
import { useOutcomeKey } from "../outcome-key.js";
import { ValueError } from "../value-error.js";
import type { MutationCallSpec } from "../mutation-call.js";
import { RootsContext } from "../renderer-context.js";
import { extendRoots, withoutRoots } from "../scope.js";
import { useMutationCalls } from "../mutation-calls.js";
import { UiError } from "../ui-error.js";

// The renderer is a chunk of its own, fetched when the first markdown is drawn.
const MarkdownView = lazy(() => import("./markdown-view.js"));

/** Which images a text may draw: any that passes the address rule, or only those at an app-relative address (the chat's transcript, whose text is not the author's). */
export type MarkdownImages = "any" | "app-relative";

/** An image a text names, its address past the address rule. */
export interface ImageToDraw {
  src: string;
  alt: string;
  title?: string;
}

/** How a text's holder draws one image; undefined for one the renderer draws itself, loaded by address. */
export type DrawImage = (image: ImageToDraw) => ReactNode | undefined;

/** A control to draw on the block of the text holding `line`, a 1-based source line. */
export interface MarkdownAnnotation {
  line: unknown;
  control: ReactNode;
}

/**
 * Markdown text, drawn as elements. Until the renderer's chunk arrives the
 * text shows preformatted, its annotations after it. Raw HTML in it is text,
 * and a link or an image that fails the address rule is plain text.
 */
export function Markdown({
  source,
  style,
  images = "any",
  fill = false,
  annotations = [],
  drawImage,
}: {
  source: string;
  style?: Style;
  images?: MarkdownImages;
  fill?: boolean;
  annotations?: readonly MarkdownAnnotation[];
  drawImage?: DrawImage;
}) {
  const pending = (
    <div data-telo-part="markdown" data-state="loading" data-fill={fill ? "true" : undefined} data-style={styleAttribute(style)}>
      <pre data-telo-part="markdown-code-pre">{source}</pre>
      {annotations.length > 0 && <div data-telo-part="markdown-unplaced-annotations">{annotations.map((each) => each.control)}</div>}
    </div>
  );
  return (
    <Suspense fallback={pending}>
      <MarkdownView source={source} style={style} images={images} fill={fill} annotations={annotations} drawImage={drawImage} />
    </Suspense>
  );
}

/** The items of a text the server names, each with a control running a call. */
interface AnnotationsSpec {
  rows: Binding;
  line: Binding;
  count?: Binding;
  /** The schema of one row, where the model the rows come from is known. */
  row?: unknown;
  action: MutationCallSpec;
}

export interface MarkdownNodeSpec {
  value: Binding;
  annotations?: AnnotationsSpec;
  style?: Style;
  fill?: boolean;
}

const itemsOf = (rows: ReturnType<typeof evaluate> | undefined): unknown[] => (rows?.kind === "value" && Array.isArray(rows.value) ? rows.value : []);

/**
 * A `markdown` node: its text a binding, nothing drawn while it reads nothing.
 * Each element of its annotations' `rows` is `row`, and puts a control on the
 * block holding its `line`: a button running the call over `row` and
 * the roots in scope, with `count` as a badge beside it, drawn as a row action
 * is. An answer lasts as long as the rows it was pressed on.
 */
export function MarkdownNode({ node }: { node: MarkdownNodeSpec }) {
  const roots = useContext(RootsContext);
  const spec = node.annotations;
  // The text and the badges are this place's; each annotation's control is a place of its own.
  const textReads = useMemo(() => clockBindings([node.value, spec?.rows]), [node.value, spec?.rows]);
  const rowReads = useMemo(() => clockBindings([spec?.line, spec?.count]), [spec?.line, spec?.count]);
  useClockSite(textReads.length + rowReads.length > 0, () => {
    const listed = spec ? itemsOf(evaluate(spec.rows, roots)) : [];
    return [outcomeKey(textReads, roots), ...listed.map((item) => outcomeKey(rowReads, extendRoots(roots, { row: item ?? {} }, { row: spec?.row })))].join("\u0001");
  });
  // An annotation's `row` is its own element, never one an enclosing record binds.
  const around = useMemo(() => withoutRoots(roots, ["row"]), [roots]);
  const actions = useMutationCalls(spec ? [spec.action] : [], around, () => {}, undefined, spec?.row);
  const read = evaluate(node.value, roots);
  const rows = spec ? evaluate(spec.rows, roots) : undefined;
  const items = itemsOf(rows);
  // The answers last as long as the rows' outcome is the same.
  const rowsKey = useOutcomeKey(rows);
  useEffect(() => actions.clear(), [rowsKey]);
  if (read.kind === "failure") return <ValueError />;
  const source = read.kind === "value" ? read.value : "";
  if (typeof source !== "string") {
    throw new UiError("ERR_UI_NODE_INVALID", "A 'markdown' node's value is not a string.");
  }
  const annotations: MarkdownAnnotation[] = spec
    ? items.flatMap((item, index): MarkdownAnnotation[] => {
        const row = (item ?? {}) as Record<string, unknown>;
        const scope = extendRoots(roots, { row }, { row: spec.row });
        const line = evaluate(spec.line, scope);
        // A line that holds nothing or fails puts no control on any block.
        if (line.kind !== "value") return [];
        const count = spec.count === undefined ? undefined : evaluate(spec.count, scope);
        const badge =
          count?.kind === "failure" ? (
            <span data-telo-part="badge">
              <ValueError />
            </span>
          ) : count?.kind === "value" ? (
            <span data-telo-part="badge">{String(count.value)}</span>
          ) : null;
        return [
          {
            line: line.value,
            control: (
              <span key={index} data-telo-part="markdown-annotation">
                {actions.control(0, row, String(index), { beside: badge })}
              </span>
            ),
          },
        ];
      })
    : [];
  return (
    <>
      <Markdown source={source} style={node.style} fill={node.fill === true} annotations={annotations} />
      {actions.dialog}
    </>
  );
}
