import type { ControlName } from "../../contract/ui-react-controls.js";

/**
 * Each built-in control's mechanics: the layout its own elements need to work,
 * one stylesheet per control in the `telo.control` layer. The application
 * serves each separately and names it per control, so the mechanics of a
 * control a theme replaces are not served. Colour, spacing and type are the
 * theme's.
 */
const layer = (rules: string[]) => `@layer telo.control {\n${rules.map((rule) => `  ${rule}\n`).join("")}}\n`;

const entry = (parts: string[]) => {
  const any = `:is(${parts.map((part) => `[data-telo-part="${part}"]`).join(", ")})`;
  return [
    `${any} { box-sizing: border-box; min-width: 0; }`,
    ...(parts.includes("input") ? ['[data-telo-part="input"] { width: 100%; }'] : []),
    ...(parts.includes("filter-input")
      ? ['/* In an overlay, and in a bar beside its content, a filter is as wide as its column. */',
         ':is([data-telo-part="surface"], [data-placement="aside"]) [data-telo-part="filter"] [data-telo-part="filter-input"] { width: 100%; max-width: none; }']
      : []),
  ];
};

/** An option with a hint wraps, the hint on a line of its own under the label. */
const hinted = (item: string) => [
  `[data-telo-part="${item}"]:has(> [data-telo-part="option-hint"]) { flex-wrap: wrap; }`,
  `[data-telo-part="${item}"] > [data-telo-part="option-hint"] { flex-basis: 100%; white-space: normal; overflow-wrap: anywhere; }`,
];

/** A list holding hints is as wide as its anchor, or twelve controls, never the longest hint. */
const hintedList = (content: string) =>
  `[data-telo-part="${content}"]:has([data-telo-part="option-hint"]) { max-width: min(max(var(--ui-react-control-anchor-width, 0px), calc(var(--ui-react-control-height) * 12)), calc(100vw - calc(var(--ui-react-control-height) * 0.5))); }`;

const choiceList = [
  ':is([data-telo-part="select"], [data-telo-part="filter-select"], [data-telo-part="select-item"]) [data-telo-part="icon"] { flex: none; pointer-events: none; }',
  '[data-telo-part="select"] { width: 100%; }',
  ':is(button[data-telo-part="select"], button[data-telo-part="filter-select"]) { justify-content: space-between; box-sizing: border-box; min-width: 0; }',
  ':is([data-telo-part="select"], [data-telo-part="filter-select"]) > span { overflow: hidden; text-overflow: ellipsis; }',
  ':is([data-telo-part="surface"], [data-placement="aside"]) [data-telo-part="filter"] [data-telo-part="filter-select"] { width: 100%; max-width: none; }',
  "/* Placed against its trigger: the placement sets the anchor's width, the height left and the corner it grows from. */",
  '[data-telo-part="select-content"] { box-sizing: border-box; z-index: 50; overflow-x: hidden; overflow-y: auto; min-width: max(calc(var(--ui-react-control-height) * 4.5), var(--ui-react-control-anchor-width, 0px)); max-height: var(--ui-react-control-available-height, 100vh); transform-origin: var(--ui-react-control-origin); }',
  '[data-telo-part="select-item"] { position: relative; display: flex; align-items: center; cursor: default; user-select: none; }',
  '[data-telo-part="select-item"] [data-telo-part="icon"] { position: absolute; }',
  ...hinted("select-item"),
  hintedList("select-content"),
];

const overlay = '[data-telo-part="surface-overlay"] { position: fixed; inset: 0; z-index: 50; }';

const centred = (surface: string, width: string) =>
  `[data-surface="${surface}"] { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 50; width: min(var(--telo-width-${width}), calc(100vw - var(--ui-react-control-height))); max-height: calc(100vh - var(--ui-react-control-height)); }`;

export const CONTROL_MECHANICS: Readonly<Partial<Record<ControlName, string>>> = {
  TextInput: layer(entry(["input", "filter-input", "picker-search", "range-search"]).concat('[data-telo-part="picker-search"], [data-telo-part="range-search"] { width: 100%; }')),
  PasswordInput: layer(entry(["input", "filter-input"])),
  NumberInput: layer(entry(["input", "filter-input"])),
  TextArea: layer(['[data-telo-part="textarea"] { box-sizing: border-box; min-width: 0; width: 100%; }']),
  DateInput: layer(entry(["input", "filter-input"])),
  DateTimeInput: layer(entry(["input"])),
  TimeInput: layer(entry(["input"])),
  DateRangeInput: layer([
    "/* Each date under its label's column. */",
    '[data-telo-part="date-range"] { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; min-width: 0; }',
    ':is([data-telo-part="date-range-from"], [data-telo-part="date-range-to"]) { box-sizing: border-box; min-width: 0; width: 100%; }',
  ]),
  RangeCalendar: layer([
    "/* A header of month arrows and pickers, then the months side by side, each a grid of seven weekdays and a week's number before them. */",
    '[data-telo-part="range-calendar"] { display: flex; flex-wrap: wrap; align-content: flex-start; min-width: 0; }',
    "/* Equal outer columns centre the month and year; not auto margins, which a theme's button reset removes. */",
    '[data-telo-part="range-calendar-header"] { display: grid; grid-template-columns: 1fr auto auto 1fr; flex-basis: 100%; align-items: center; }',
    ':is([data-telo-part="range-calendar-previous"], [data-telo-part="range-calendar-next"]) { display: inline-flex; flex: none; align-items: center; justify-content: center; }',
    '[data-telo-part="range-calendar-next"] { justify-self: end; }',
    '[data-telo-part="range-calendar-months"] { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); flex-basis: 100%; }',
    '[data-telo-part="range-calendar-month"] { display: flex; flex: 1 1 calc(var(--ui-react-control-height) * 9.5); flex-direction: column; min-width: 0; }',
    "/* Not `width: 100%`: a fixed table with a percentage width claims a huge max-content width, stretching a popover sized to it. */",
    '[data-telo-part="range-calendar-grid"] { border-collapse: separate; border-spacing: 0; width: 0; min-width: 100%; table-layout: fixed; }',
    ':is([data-telo-part="range-calendar-weekday"], [data-telo-part="range-calendar-day"], [data-telo-part="range-calendar-week"]) { text-align: center; }',
    ':is([data-telo-part="range-calendar-day"], [data-telo-part="range-calendar-week"]) { cursor: pointer; user-select: none; }',
    "/* One month's heading is the header's pickers: its title stays for assistive technology alone. */",
    '[data-telo-part="range-calendar"]:not(:has([data-telo-part="range-calendar-month"] ~ [data-telo-part="range-calendar-month"])) [data-telo-part="range-calendar-title"] { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }',
  ]),
  TagsInput: layer([
    ':is([data-telo-part="tags"], [data-telo-part="filter-tags"]) { display: flex; flex-wrap: wrap; align-items: center; box-sizing: border-box; }',
    ':is([data-telo-part="tag"], [data-telo-part="filter-tag"]) { display: inline-flex; align-items: center; white-space: nowrap; }',
    ':is([data-telo-part="tags"] > [data-telo-part="input"], [data-telo-part="filter-tags"] > [data-telo-part="filter-input"]) { flex: 1 1 calc(var(--ui-react-control-height) * 2); width: auto; box-sizing: border-box; min-width: 0; }',
    ':is([data-telo-part="tag-remove"], [data-telo-part="filter-tag-remove"]) > [data-telo-part="icon"] { flex: none; pointer-events: none; }',
  ]),
  FileInput: layer([
    '[data-telo-part="files"] { position: relative; display: flex; flex-direction: column; box-sizing: border-box; min-width: 0; }',
    '[data-telo-part="files-choose"] { align-self: flex-start; }',
    '[data-telo-part="files-dropzone"] { flex-direction: column; box-sizing: border-box; width: 100%; }',
    '[data-telo-part="file"] { display: flex; align-items: center; min-width: 0; }',
    '[data-telo-part="file-name"] { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    ':is([data-telo-part="file-size"], [data-telo-part="file-remove"]) { flex: none; white-space: nowrap; }',
    ':is([data-telo-part="files-choose"], [data-telo-part="files-dropzone"], [data-telo-part="file-remove"]) > [data-telo-part="icon"] { flex: none; pointer-events: none; }',
    "/* The drop mark covers the field and takes no pointer, so the drag does not leave the field when it reaches it. */",
    '[data-telo-part="files-drop"] { position: absolute; inset: 0; z-index: 1; display: flex; align-items: center; justify-content: center; pointer-events: none; }',
  ]),
  Checkbox: layer([
    "/* A boolean field is one line: the box, then its label. */",
    '[data-telo-part="field"]:has(> [data-telo-part="checkbox"]) { flex-direction: row; flex-wrap: wrap; align-items: center; }',
    '[data-telo-part="field"]:has(> [data-telo-part="checkbox"]) > [data-telo-part="field-error"] { flex-basis: 100%; }',
    '[data-telo-part="checkbox"] > [data-telo-part="icon"] { flex: none; pointer-events: none; }',
  ]),
  Switch: layer([
    "/* A switch field is one line: the switch, then its label. The thumb is the switch's `::before`. */",
    '[data-telo-part="field"]:has(> [data-telo-part="switch"]) { flex-direction: row; flex-wrap: wrap; align-items: center; }',
    '[data-telo-part="field"]:has(> [data-telo-part="switch"]) > [data-telo-part="field-error"] { flex-basis: 100%; }',
    ':is([data-telo-part="switch"], [data-telo-part="filter-toggle"]) { position: relative; }',
    ':is([data-telo-part="switch"], [data-telo-part="filter-toggle"])::before { content: ""; position: absolute; }',
  ]),
  Slider: layer([
    "/* The track is the first child, the range inside it; the thumb is the element with the slider role. */",
    ':is([data-telo-part="slider"], [data-telo-part="filter-slider"]) { position: relative; display: flex; align-items: center; touch-action: none; user-select: none; }',
    ':is([data-telo-part="slider"], [data-telo-part="filter-slider"]) > :first-child { position: relative; flex: 1; }',
    ':is([data-telo-part="slider"], [data-telo-part="filter-slider"]) > :first-child > * { position: absolute; height: 100%; }',
    ':is([data-telo-part="slider"], [data-telo-part="filter-slider"]) [role="slider"] { display: block; }',
    "/* The value sits past the track's end, so its width never moves the track; the theme leaves it room. */",
    ':is([data-telo-part="slider-value"], [data-telo-part="filter-slider-value"]) { position: absolute; inset-block: 0; inset-inline-start: 100%; display: flex; align-items: center; white-space: nowrap; pointer-events: none; }',
  ]),
  OptionGroup: layer([
    ':is([data-telo-part="options"], [data-telo-part="filter-options"], [data-telo-part="filters-presets"]) { display: inline-flex; flex-wrap: wrap; align-items: center; }',
    ':is([data-telo-part="options"], [data-telo-part="filters-presets"]) { align-self: flex-start; }',
    "/* Options with a hint stand one under another and wrap, also under a theme that styles no hint. */",
    ':is([data-telo-part="options"], [data-telo-part="filter-options"]):has([data-telo-part="option-hint"]) { flex-direction: column; align-items: stretch; }',
    ':is([data-telo-part="option"], [data-telo-part="filter-option"]):has(> [data-telo-part="option-hint"]) { flex-wrap: wrap; min-height: fit-content; }',
    ':is([data-telo-part="option"], [data-telo-part="filter-option"]) > [data-telo-part="option-hint"] { flex-basis: 100%; white-space: normal; overflow-wrap: anywhere; text-align: start; }',
  ]),
  Listbox: layer([
    "/* The list scrolls on its own, which is what reads the next page at its end. */",
    '[data-telo-part="picker-list"] { list-style: none; margin: 0; padding: 0; max-height: min(calc(var(--ui-react-control-height) * 10), 60vh); overflow-y: auto; }',
    '[data-telo-part="picker-option"] { display: flex; align-items: baseline; cursor: default; user-select: none; }',
    ...hinted("picker-option"),
  ]),
  Select: layer(choiceList),
  MultiSelect: layer(choiceList),
  Combobox: layer([
    '[data-telo-part="search-input"] { box-sizing: border-box; flex: 1 1 calc(var(--ui-react-control-height) * 4); min-width: 0; }',
    "/* Placed against its box: the placement sets the anchor's width, the height left and the corner it grows from. */",
    '[data-telo-part="combobox-content"] { box-sizing: border-box; z-index: 50; overflow-x: hidden; overflow-y: auto; min-width: max(calc(var(--ui-react-control-height) * 6), var(--ui-react-control-anchor-width, 0px)); max-height: var(--ui-react-control-available-height, 100vh); transform-origin: var(--ui-react-control-origin); }',
    '[data-telo-part="combobox-item"] { position: relative; display: flex; align-items: center; cursor: default; user-select: none; }',
    '[data-telo-part="combobox-item"] [data-telo-part="icon"] { position: absolute; flex: none; pointer-events: none; }',
    ...hinted("combobox-item"),
    hintedList("combobox-content"),
  ]),
  Dialog: layer([
    overlay,
    centred("dialog", "md"),
    '[data-surface="dialog"][data-size="sm"] { width: min(var(--telo-width-sm), calc(100vw - var(--ui-react-control-height))); }',
    '[data-surface="dialog"][data-size="lg"] { width: min(var(--telo-width-lg), calc(100vw - var(--ui-react-control-height))); }',
    '[data-surface="dialog"][data-size="full"] { width: calc(100vw - var(--ui-react-control-height)); height: calc(100vh - var(--ui-react-control-height)); }',
  ]),
  Drawer: layer([
    overlay,
    '[data-surface="drawer"] { position: fixed; z-index: 50; max-width: 100vw; max-height: 100vh; }',
    '[data-surface="drawer"]:is([data-side="start"], [data-side="end"]) { top: 0; bottom: 0; width: var(--telo-width-md); }',
    '[data-surface="drawer"][data-side="start"] { inset-inline-start: 0; }',
    '[data-surface="drawer"][data-side="end"] { inset-inline-end: 0; }',
    '[data-surface="drawer"]:is([data-side="top"], [data-side="bottom"]) { left: 0; right: 0; height: 50vh; }',
    '[data-surface="drawer"][data-side="top"] { top: 0; }',
    '[data-surface="drawer"][data-side="bottom"] { bottom: 0; }',
    '[data-surface="drawer"][data-size="sm"]:is([data-side="start"], [data-side="end"]) { width: var(--telo-width-sm); }',
    '[data-surface="drawer"][data-size="lg"]:is([data-side="start"], [data-side="end"]) { width: var(--telo-width-lg); }',
    '[data-surface="drawer"][data-size="full"]:is([data-side="start"], [data-side="end"]) { width: 100vw; }',
    '[data-surface="drawer"][data-size="sm"]:is([data-side="top"], [data-side="bottom"]) { height: 30vh; }',
    '[data-surface="drawer"][data-size="lg"]:is([data-side="top"], [data-side="bottom"]) { height: 75vh; }',
    '[data-surface="drawer"][data-size="full"]:is([data-side="top"], [data-side="bottom"]) { height: 100vh; }',
  ]),
  Popover: layer([
    '[data-surface="popover"] { z-index: 50; width: min(var(--telo-width-sm), calc(100vw - calc(var(--ui-react-control-height) * 0.5))); max-height: var(--ui-react-control-available-height, calc(100vh - calc(var(--ui-react-control-height) * 0.5))); transform-origin: var(--ui-react-control-origin); }',
    "/* A popover holding a date range is wide enough for the range's two columns. */",
    '[data-surface="popover"]:has([data-telo-part="range-panel"]) { width: max-content; max-width: calc(100vw - calc(var(--ui-react-control-height) * 0.5)); }',
  ]),
  Confirmation: layer([overlay, centred("confirmation", "sm")]),
  Menu: layer([
    '[data-telo-part="menu"] { box-sizing: border-box; z-index: 50; overflow-x: hidden; overflow-y: auto; min-width: max(calc(var(--ui-react-control-height) * 4.5), var(--ui-react-control-anchor-width, 0px)); max-height: var(--ui-react-control-available-height, 100vh); transform-origin: var(--ui-react-control-origin); }',
    '[data-telo-part="menu-item"] { position: relative; display: flex; align-items: center; cursor: default; user-select: none; }',
  ]),
  Tooltip: layer(['[data-telo-part="tooltip"] { z-index: 50; width: fit-content; transform-origin: var(--ui-react-control-origin); }']),
  Toaster: layer([
    "/* At its edge over every other layer; below the breakpoint across the width, above a tab bar. */",
    '[data-telo-part="toaster"] { position: fixed; z-index: 60; box-sizing: border-box; display: flex; flex-direction: column; width: min(var(--telo-width-sm), calc(100vw - var(--ui-react-control-height))); max-height: calc(100vh - var(--ui-react-control-height)); overflow-y: auto; }',
    '[data-telo-part="toaster"][data-side="top"] { top: calc(var(--ui-react-control-height) * 0.5); }',
    '[data-telo-part="toaster"][data-side="bottom"] { bottom: calc(var(--ui-react-control-height) * 0.5); }',
    '[data-telo-part="toaster"][data-align="start"] { inset-inline-start: calc(var(--ui-react-control-height) * 0.5); }',
    '[data-telo-part="toaster"][data-align="end"] { inset-inline-end: calc(var(--ui-react-control-height) * 0.5); }',
    '[data-telo-part="toaster"][data-align="center"] { left: 50%; transform: translateX(-50%); }',
    'body:has([data-telo-part="app"][data-compact="true"]) [data-telo-part="toaster"] { left: calc(var(--ui-react-control-height) * 0.25); right: calc(var(--ui-react-control-height) * 0.25); width: auto; transform: none; }',
    'body:has([data-telo-part="app"][data-compact="true"]) [data-telo-part="toaster"][data-side="bottom"] { bottom: calc(var(--ui-react-tab-bar-height, 0px) + calc(var(--ui-react-control-height) * 0.25)); }',
    '[data-telo-part="toast"] { position: relative; box-sizing: border-box; touch-action: pan-y; }',
    '[data-telo-part="toast"] [data-telo-part="icon"] { flex: none; pointer-events: none; }',
  ]),
  Navigation: layer([
    "/* The entries in a row, or in a column; in a row or a rail each open group's panel over the page, placed against its button, in a column its entries in place beneath it. */",
    '[data-telo-part="navigation"] { box-sizing: border-box; min-width: 0; }',
    ':is([data-telo-part="navigation"], [data-telo-part="nav-panel"]) ul { display: flex; list-style: none; margin: 0; padding: 0; min-width: 0; }',
    '[data-telo-part="navigation"][data-layout="horizontal"] > ul { flex-direction: row; flex-wrap: nowrap; align-items: center; }',
    ':is([data-telo-part="navigation"]:not([data-layout="horizontal"]) > ul, [data-telo-part="nav-panel"] ul, [data-telo-part="nav-group"]) { flex-direction: column; align-items: stretch; }',
    ':is([data-telo-part="navigation"], [data-telo-part="nav-panel"]) li { display: flex; flex-direction: column; flex: none; min-width: 0; }',
    ':is([data-telo-part="nav-item"], [data-telo-part="nav-toggle"]) { display: flex; align-items: center; box-sizing: border-box; white-space: nowrap; }',
    '[data-telo-part="nav-toggle"] > [data-telo-part="icon"] { flex: none; pointer-events: none; }',
    '[data-telo-part="nav-panel"] { box-sizing: border-box; z-index: 50; overflow-x: hidden; overflow-y: auto; min-width: max(calc(var(--ui-react-control-height) * 4.5), var(--ui-react-control-anchor-width, 0px)); max-width: calc(100vw - calc(var(--ui-react-control-height) * 0.5)); max-height: var(--ui-react-control-available-height, 100vh); transform-origin: var(--ui-react-control-origin); }',
    '[data-telo-part="nav-group"] { box-sizing: border-box; }',
  ]),
  Tabs: layer([
    "/* The tabs in a row above the chosen tab's panel. */",
    '[data-telo-part="tabs"] { display: flex; flex-direction: column; min-width: 0; }',
    '[data-telo-part="tab-list"] { display: flex; flex-wrap: nowrap; align-items: stretch; overflow-x: auto; overflow-y: hidden; }',
    '[data-telo-part="tab"] { flex: none; white-space: nowrap; }',
    '[data-telo-part="tab-panel"] { min-width: 0; }',
    "/* Filling, the shown panel passes the room on to what it holds. */",
    '[data-telo-part="tab-panel"][data-fill="true"] { display: flex; flex-direction: column; }',
  ]),
  Icon: layer(['[data-telo-part="icon"] { flex: none; pointer-events: none; }']),
};

/** The file a control's mechanics are served as: `select.css`, `date-time-input.css`. */
export const mechanicsFileName = (control: string) => `${control.replace(/[A-Z]/g, (letter, at) => (at === 0 ? "" : "-") + letter.toLowerCase())}.css`;
