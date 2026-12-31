/**
 * The base layer's spacing of what a column stacks, and the room a surface
 * makes for its close button. Written as named pieces because the selectors are
 * their product; the application serves it as a stylesheet of its own, right
 * after the renderer's.
 *
 * A theme gives a column it spaces `--ui-react-flow-gap`, the gap it draws, and
 * says at `:root` how far a heading stands from what precedes and follows it
 * (`--ui-react-heading-above`, `-below`), a subtitle from its title
 * (`--ui-react-subtitle-above`) and one block from another in a box
 * (`--ui-react-block-above`). What is set nowhere adds nothing.
 */

const part = (name: string) => `[data-telo-part="${name}"]`;
const anyOf = (selectors: string[]) => `:is(${selectors.join(", ")})`;

const TEXT = part("text");
const FRAGMENT = part("fragment");
const PRESS = part("press");
const BARE = "div:not([data-telo-part])";
/** A wrapper drawing no box: what a node's `visible` and a fragment draw around it. */
const WRAPPER = anyOf([BARE, FRAGMENT]);
/** What stands among siblings without being drawn: hidden, a press, a wrapper holding nothing. */
const UNDRAWN = anyOf(["[hidden]", PRESS, `${BARE}:empty`, `${FRAGMENT}:empty`]);

const STAT = '[data-style~="stat"]';
const MUTED = `${TEXT}[data-style~="muted"]:not(${STAT})`;
const H1 = `h1${TEXT}`;
const HEADING = `h2${TEXT}:not(${STAT})`;

/** What flows in a line, which no box stacks. */
const INLINE = ["badge", "link", "button", "command", "value", "time", "image", "svg"].map(part);
/** Those of them a vertical margin moves: plain inline text follows what is above it directly. */
const SPACED_INLINE = [
  ...["badge", "button", "command", "image", "svg"].map(part),
  `${part("link")}[data-button]`,
  ...["value", "time"].map((name) => `${part(name)}${STAT}`),
];
const BLOCK = `[data-telo-part]:not(${[...INLINE, PRESS, FRAGMENT].join(", ")})`;

const COLUMNS = [
  ...["page", "stack", "card", "box", "surface-body", "query"].map(part),
  '[role="tabpanel"]',
  part("collapsible-content"),
  part("split-content"),
];
/** A child of what these rules space, or of a wrapper standing for one: nothing else carries a flag. A rule
 *  tests it before anything looking along siblings, so a long table's cells are passed over at once. */
const FLOWING = `${anyOf([...COLUMNS, WRAPPER])} > *`;
const BOX = `${part("box")}:not([data-fill="true"])`;
const IN_BOX = `${anyOf([BOX, WRAPPER])} > *`;
/** What a box stacks, through two wrappers. */
const BOXED = anyOf([`${BOX} > *`, `${BOX} > ${WRAPPER} > *`, `${BOX} > ${WRAPPER} > ${WRAPPER} > *`]);

/** `x`, or a wrapper drawn last holding it. */
const ending = (x: string) =>
  anyOf([
    `${x}:not([hidden])`,
    `${WRAPPER}:not([hidden])${anyOf([`:has(> ${x}:last-child)`, `:has(> ${BARE}:not([hidden]) > ${x}:last-child)`])}`,
  ]);

/** What directly follows `x`, past up to three nodes not drawn. */
const after = (x: string, subject: string) =>
  `${anyOf([x, `${x} + ${UNDRAWN}`, `${x} + ${UNDRAWN} + ${UNDRAWN}`, `${x} + ${UNDRAWN} + ${UNDRAWN} + ${UNDRAWN}`])} + :where(${subject})`;

/** A muted text with nothing drawn before it, alone in its wrappers. */
const OPENING_MUTED = `${anyOf([MUTED, `${WRAPPER}:has(> ${MUTED}:only-child)`, `${WRAPPER}:has(> ${BARE}:only-child > ${MUTED}:only-child)`])}:not(${[
  "",
  `${WRAPPER} > `,
  `${WRAPPER} > ${WRAPPER} > `,
]
  .map((within) => `:not(${UNDRAWN}) ~ ${within}*`)
  .join(", ")})`;

/** The muted text directly under a heading. */
const HEADING_SUBTITLE = `:is(${after(ending(HEADING), FLOWING)}):is(${ending(MUTED)})`;

/**
 * Where a node stands, as registered properties that are not inherited: only a
 * wrapper hands them on. `follows` and `followed` say whether something is drawn
 * before and after; the others how far to stand from what is directly above.
 */
const POSITION = ["follows", "followed"];
const DISTANCES = ["own-above", "under-label", "under-first-label", "under-stat", "under-title", "under-heading-end", "under-block"];
const registered = [
  ...POSITION.map((flag) => `@property --ui-react-${flag} { syntax: "*"; inherits: false; initial-value: 0; }`),
  ...DISTANCES.map((flag) => `@property --ui-react-${flag} { syntax: "*"; inherits: false; }`),
];
const set = (flags: string[], value: string) => flags.map((flag) => `--ui-react-${flag}: ${value};`).join(" ");
const MARKS = DISTANCES.filter((flag) => flag !== "own-above");

/** A surface drawing a close button and no title of its own. */
const SURFACE_BODY = part("surface-body");
const UNTITLED = `${part("surface")}:has(> ${part("surface-close")}):not(:has(> ${part("surface-header")}))`;
/** What the body opens with: nothing drawn before it, and inside nothing that draws a frame. */
const OPENING = `:not(${[
  "[hidden]",
  "[hidden] *",
  `${SURFACE_BODY} :not(${UNDRAWN}) ~ *`,
  `${SURFACE_BODY} :not(${UNDRAWN}) ~ * *`,
  `${SURFACE_BODY} [data-telo-part]:not(${[FRAGMENT, part("query"), part("surface"), SURFACE_BODY].join(", ")}) *`,
].join(", ")})`;
const HELD_TITLE = `${H1}:not([hidden] *)`;
const OPENING_TITLE = `${H1}${OPENING}`;
const OPENING_BAR = `${part("bar")}${OPENING}`;

const rules = [
  ...registered,
  `:where([data-telo-part]:not(${TEXT}, ${FRAGMENT}, ${STAT})) { --ui-react-flow-gap: 0px; --ui-react-heading-before: 0px; --ui-react-heading-after: 0px; --ui-react-subtitle-before: 0px; }`,
  `:where(${COLUMNS.join(", ")}) {
    --ui-react-heading-before: calc(var(--ui-react-heading-above, var(--ui-react-flow-gap)) - var(--ui-react-flow-gap));
    --ui-react-heading-after: calc(var(--ui-react-heading-below, var(--ui-react-flow-gap)) - var(--ui-react-flow-gap));
    --ui-react-subtitle-before: calc(var(--ui-react-subtitle-above, var(--ui-react-flow-gap)) - var(--ui-react-flow-gap));
  }`,
  `:where(${TEXT}) { margin: 0; }`,
  "/* Where a node stands among what is drawn beside it, through the wrappers, which hand their flags on to what they hold. */",
  `:where(${WRAPPER} > *) { ${set([...POSITION, ...DISTANCES], "inherit")} }`,
  `:where(${FLOWING}):where(:not(${UNDRAWN}) ~ *) { --ui-react-follows: 1; }`,
  `:where(${FLOWING}):where(:has(~ :not(${UNDRAWN}))) { --ui-react-followed: 1; }`,
  `:where(${WRAPPER} > *):where(:not(${UNDRAWN}) ~ *) { ${set(MARKS, "initial")} }`,
  "/* What directly follows a muted text, one opening its column, a stat, a title, a heading and a block is told how far from it to stand. */",
  `:where(${after(ending(MUTED), FLOWING)}) { --ui-react-under-label: var(--ui-react-subtitle-before, 0px); }`,
  `:where(${after(OPENING_MUTED, FLOWING)}) { --ui-react-under-first-label: var(--ui-react-own-above, 0px); }`,
  `:where(${after(ending(STAT), FLOWING)}) { --ui-react-under-stat: var(--ui-react-subtitle-before, 0px); }`,
  `:where(${after(ending(H1), FLOWING)}) { --ui-react-under-title: var(--ui-react-subtitle-before, 0px); }`,
  `:where(${after(ending(HEADING), FLOWING)}) { --ui-react-under-title: calc(var(--ui-react-subtitle-before, 0px) - var(--ui-react-heading-after, 0px)); --ui-react-under-heading-end: var(--ui-react-heading-after, 0px); }`,
  `:where(${after(ending(BLOCK), IN_BOX)}) { --ui-react-under-block: var(--ui-react-block-above, 0px); }`,
  "/* Under a heading or its subtitle, which already stand off what follows them, only the rest of a block's distance is added. */",
  `:where(${after(ending(HEADING), IN_BOX)}, ${after(HEADING_SUBTITLE, IN_BOX)}) { --ui-react-under-block: calc(var(--ui-react-block-above, 0px) - var(--ui-react-heading-below, 0px)); }`,
  "/* A box spaces the blocks it stacks; what is inline keeps flowing. */",
  `:where(${BOXED}):where(${BLOCK}) { --ui-react-own-above: calc(var(--ui-react-follows, 0) * var(--ui-react-block-above, 0px)); margin-block-start: var(--ui-react-own-above); }`,
  `:where(${BOXED}):where(${SPACED_INLINE.join(", ")}) { --ui-react-own-above: var(--ui-react-under-block, 0px); margin-block-start: var(--ui-react-own-above); }`,
  "/* A heading: nothing above when it is first or directly under the label opening its column, no margin when it is last. */",
  `${HEADING} {
    margin-block-start: var(--ui-react-under-first-label, calc(var(--ui-react-followed, 0) * var(--ui-react-follows, 0) * var(--ui-react-heading-before, 0px) + (1 - var(--ui-react-followed, 0)) * var(--ui-react-own-above, 0px)));
    margin-block-end: calc(var(--ui-react-followed, 0) * var(--ui-react-heading-after, 0px));
  }`,
  "/* A muted text directly under a title or a heading is its subtitle, and takes over what follows a heading; directly before or after a stat it is its label or note. */",
  `${MUTED} {
    margin-block-start: var(--ui-react-under-title, var(--ui-react-under-stat, var(--ui-react-own-above, 0px)));
    margin-block-end: calc(var(--ui-react-followed, 0) * var(--ui-react-under-heading-end, 0px));
  }`,
  `${STAT} { margin-block-start: var(--ui-react-under-label, var(--ui-react-own-above, 0px)); }`,
  "/* A figure stands on a line of its own wherever it is written. */",
  `:where(${STAT}) { display: block; }`,
  "/* Where a surface draws no title of its own, the row its body opens with shares the close button's where it holds the title: the title itself, or a bar around it, through what draws no frame. A body opening with anything else starts under the button. */",
  `${UNTITLED} > ${SURFACE_BODY} ${OPENING_TITLE},
  ${UNTITLED} > ${SURFACE_BODY} ${OPENING_BAR}:has(${HELD_TITLE}) { padding-inline-end: var(--ui-react-control-height); }`,
  `${UNTITLED}:not(:has(> ${SURFACE_BODY} ${OPENING_TITLE})):not(:has(> ${SURFACE_BODY} ${OPENING_BAR} ${HELD_TITLE})) > ${part("surface-close")} { position: static; order: -1; align-self: flex-end; }`,
];

export const SPACING_CSS = `@layer telo.base {\n${rules.map((rule) => `  ${rule}\n`).join("")}}\n`;
