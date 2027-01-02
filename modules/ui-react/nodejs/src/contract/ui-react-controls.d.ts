import type { ComponentType, ReactElement, ReactNode } from "react";

/** Why a list, a menu, a tooltip or an overlay would close, or a toast is dismissed. */
export type CloseReason = "escape" | "outside" | "close";

/** One option: a key the renderer issues, and the finished text shown for it. */
export interface Option {
  key: string;
  label: string;
}

/** One of the five control sizes: a step of the `control-height.<step>` tokens.
 *  A control puts it as `data-size` on its root parts and on every layer root it draws. */
export type Size = "xs" | "sm" | "md" | "lg" | "xl";

/** What the renderer says of the element a person focuses; the control
 *  forwards each to that element. */
export interface Semantics {
  /** How big the control is drawn. */
  size: Size;
  /** Set on the focusable element: what a label's `for` points at. */
  id: string;
  /** The accessible name, where no label element names the control. */
  label?: string;
  /** Ids of the elements describing the control, space-separated: its hint, its error. */
  describedBy?: string;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
}

export interface TextInputProps extends Semantics {
  part: "input" | "filter-input" | "picker-search" | "range-search";
  name?: string;
  type: "text" | "search";
  value: string;
  onChange(value: string): void;
  /** Given, the text is meant on Enter and on leaving the control, and Enter does nothing else. */
  onCommit?(): void;
  /** The HTML autofill token of what is typed; absent, autofill is off. */
  autocomplete?: string;
}

/** A password box: the text is masked unless `revealed`. The button showing it is the renderer's. */
export interface PasswordInputProps extends Semantics {
  part: "input" | "filter-input";
  name?: string;
  value: string;
  onChange(value: string): void;
  onCommit?(): void;
  autocomplete?: string;
  /** Whether the text is shown. */
  revealed: boolean;
}

export interface NumberInputProps extends Semantics {
  part: "input" | "filter-input";
  name?: string;
  /** Whether only whole numbers are entered. */
  integer: boolean;
  /** The number as its typed text, or `""`. */
  value: string;
  onChange(value: string): void;
  onCommit?(): void;
}

export interface TextAreaProps extends Semantics {
  name?: string;
  value: string;
  onChange(value: string): void;
}

export interface DateInputProps extends Semantics {
  part: "input" | "filter-input";
  name?: string;
  /** The language the page is in. */
  lang: string;
  /** `YYYY-MM-DD`, or `""`. */
  value: string;
  onChange(value: string): void;
  onCommit?(): void;
}

export interface DateTimeInputProps extends Semantics {
  name?: string;
  lang: string;
  /** `YYYY-MM-DDTHH:mm`, or `""`. */
  value: string;
  onChange(value: string): void;
}

export interface TimeInputProps extends Semantics {
  name?: string;
  lang: string;
  /** `HH:mm`, or `""`. */
  value: string;
  onChange(value: string): void;
}

export interface TagsInputProps extends Semantics {
  /** The parts of the box, of one value, of its remove button and of what is typed into. */
  parts: {
    root: "tags" | "filter-tags";
    tag: "tag" | "filter-tag";
    remove: "tag-remove" | "filter-tag-remove";
    input: "input" | "filter-input";
  };
  /** What one value is typed as. */
  type: "text" | "number" | "date" | "datetime-local" | "time";
  values: string[];
  /** The accessible name of each value's remove button, in the order of `values`. */
  removeLabels: string[];
  onChange(values: string[]): void;
}

/** A file the control lists: a key the renderer issues, and the finished texts shown for it. */
export interface ChosenFile {
  key: string;
  name: string;
  /** Its size as a person reads it, in the page's language. */
  sizeText: string;
  /** The accessible name of its remove button. */
  removeLabel: string;
}

export interface FileInputProps extends Semantics {
  /** The look: a button choosing files, or a dropzone that also chooses when pressed. */
  display: "button" | "dropzone";
  /** Whether several files are chosen at once. */
  multiple: boolean;
  /** The picker's filter, as an `<input accept>` reads it, or `""` for none. */
  accept: string;
  /** The files chosen so far, in order. */
  files: ChosenFile[];
  /** What the choosing button or the dropzone reads. */
  chooseLabel: string;
  /** What the drop mark reads while files would land on this field. */
  dropLabel: string;
  /** Whether files dragged anywhere on the window would land on this field. */
  dropping: boolean;
  /** Files the person picked or dropped, to admit or refuse: the renderer judges them. */
  onFiles(files: File[]): void;
  /** The files left after one is removed, as given. */
  onChange(files: ChosenFile[]): void;
}

/** A range as its two dates hold it: `YYYY-MM-DD`, or `""`. */
export interface DateRange {
  from: string;
  to: string;
}

export interface DateRangeInputProps {
  /** How big the control is drawn. */
  size: Size;
  /** Set on the group; the two dates carry `<id>-from` and `<id>-to`. */
  id: string;
  /** The group's accessible name. */
  label: string;
  describedBy?: string;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
  /** What labels the first date and the second. */
  fromLabel: string;
  toLabel: string;
  lang: string;
  value: DateRange;
  onChange(value: DateRange): void;
}

/** A week a calendar draws its number beside, and picks whole. */
export interface CalendarWeek {
  /** Its first day, `YYYY-MM-DD`: the row starting on it carries its number. */
  start: string;
  /** Its number as finished text. */
  label: string;
}

export interface RangeCalendarProps {
  /** Set on the root. */
  id: string;
  /** The calendar's accessible name. */
  label: string;
  /** The language the page is in: month and weekday names are drawn in it. */
  lang: string;
  /** The weekday each row starts on. */
  weekStart: "monday" | "saturday" | "sunday";
  /** The first month shown, `YYYY-MM`. */
  month: string;
  /** How many months are shown side by side, from `month` on. */
  months: 1 | 2;
  /** Today, `YYYY-MM-DD`: marked, and where the focus starts while no chosen day is shown. */
  today: string;
  /** The range drawn as chosen: either end `""` where it is open, both for none. */
  value: DateRange;
  /** The weeks shown with their numbers, each picking its week; left out, none is drawn. */
  weeks?: CalendarWeek[];
  /** The accessible names of the month picker and the year picker. */
  monthLabel: string;
  yearLabel: string;
  /** The accessible names of the buttons stepping the month shown back and forward. */
  previousLabel: string;
  nextLabel: string;
  /** Another month is to be shown first: picked, or reached by the keyboard. */
  onMonthChange(month: string): void;
  /** A day is pressed. */
  onPick(day: string): void;
  /** A week's number is pressed: the week is picked whole. */
  onPickWeek(start: string): void;
}

export interface CheckboxProps extends Semantics {
  name?: string;
  checked: boolean;
  onChange(checked: boolean): void;
}

export interface SwitchProps extends Semantics {
  part: "switch" | "filter-toggle";
  checked: boolean;
  onChange(checked: boolean): void;
}

export interface SliderProps extends Semantics {
  /** The root's part; the position drawn as text is `slider-value` or `filter-slider-value`. */
  part: "slider" | "filter-slider";
  min: number;
  max: number;
  step: number;
  /** The position as a number's typed text. */
  value: string;
  /** What the position is read out as, where its number alone is not it. */
  valueText?: string;
  onChange(value: string): void;
  /** The position is let go. */
  onCommit(): void;
}

export interface OptionGroupProps extends Semantics {
  parts: {
    root: "options" | "filter-options" | "filters-presets";
    option: "option" | "filter-option" | "filters-preset";
  };
  /** Any number chosen, or at most one. */
  multiple: boolean;
  /** `hint`: finished text drawn under the label. */
  options: (Option & { hint?: string })[];
  /** The chosen keys. */
  value: string[];
  onChange(value: string[]): void;
}

export interface SelectProps extends Semantics {
  part: "select" | "filter-select";
  /** `hint`: finished text drawn under the label in the list, never in the trigger. */
  options: (Option & { hint?: string })[];
  /** The chosen key, or `""`. */
  value: string;
  /** Shown while nothing is chosen. */
  placeholder: string;
  /** The entry choosing nothing, which reports `""`. */
  noneLabel: string;
  open: boolean;
  /** Whether more options are being read. */
  loading: boolean;
  /** Whether a further page of options exists. */
  hasMore: boolean;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  onChange(value: string): void;
  /** The list is scrolled to its end. */
  onEndReached?(): void;
}

export interface MultiSelectProps extends Semantics {
  part: "select" | "filter-select";
  /** `hint`: finished text drawn under the label in the list, never in the trigger. */
  options: (Option & { hint?: string })[];
  /** The chosen keys, in the options' order. */
  value: string[];
  placeholder: string;
  open: boolean;
  loading: boolean;
  hasMore: boolean;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  onChange(value: string[]): void;
  onEndReached?(): void;
}

/** One entry of a combobox's list. */
export interface ComboboxEntry extends Option {
  /** Finished text drawn with the label. */
  hint?: string;
  /** Given, the entry is checkable and says whether it is checked; without it, it is picked and nothing more. */
  checked?: boolean;
}

/** A labelled section of a combobox's list. */
export interface ComboboxGroup {
  /** Issued by the renderer, unique in the list. */
  key: string;
  /** The section's heading; without it, the section is unlabelled. */
  label?: string;
  entries: ComboboxEntry[];
}

export interface ComboboxProps extends Semantics {
  /** What is typed. */
  value: string;
  placeholder: string;
  /** The list is shown; it is drawn only while it has an entry. */
  open: boolean;
  /** What the list is placed against, where it is not the box itself. */
  anchor?: HTMLElement | null;
  /** The sections, in order; an entry's key is unique in the whole list. */
  groups: ComboboxGroup[];
  /** The key of the entry the box announces as highlighted, or `""`. */
  highlighted: string;
  onChange(value: string): void;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  /** The arrow keys, or the pointer over an entry, move the highlight to this key. */
  onHighlight(key: string): void;
  /** Enter on the highlighted entry, or a press on an entry. */
  onPick(key: string): void;
  /** Backspace in a box with nothing typed. */
  onBackspace(): void;
}

export interface ListboxProps {
  /** How big the control is drawn. */
  size: Size;
  /** The list's accessible name. */
  label: string;
  multiple: boolean;
  options: (Option & { hint?: string })[];
  value: string[];
  loading: boolean;
  hasMore: boolean;
  onChange(value: string[]): void;
  onEndReached?(): void;
}

/** What every overlay is given beside its own props. */
export interface OverlayProps {
  open: boolean;
  /** Set on the root as given: what the styling contract documents on `surface`. */
  attributes: Record<string, string>;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  /** What the renderer draws inside: header, body, actions. */
  children: ReactNode;
}

export interface DialogProps extends OverlayProps {
  modal: boolean;
  /** The id of the title the renderer draws. */
  labelledBy: string;
  describedBy?: string;
}

export interface DrawerProps extends DialogProps {
  side: "start" | "end" | "top" | "bottom";
}

export interface PopoverProps extends OverlayProps {
  /** What it is placed against. */
  anchor: HTMLElement | null;
  side: "start" | "end" | "top" | "bottom";
  align?: "start" | "center" | "end";
  labelledBy?: string;
}

export interface ConfirmationProps extends OverlayProps {
  labelledBy: string;
  describedBy: string;
}

/** One thing a menu offers. */
export interface MenuItem extends Option {
  /** The entry cannot be chosen: it is drawn and focusable, with `aria-disabled`, and reports nothing. */
  disabled?: boolean;
  /** Why or what, as finished text: shown in a `tooltip` while the entry is highlighted. */
  hint?: string;
}

export interface MenuProps {
  /** How big the menu is drawn: the step of the button it opens from. */
  size: Size;
  open: boolean;
  /** The things to do, each a key and its finished text. */
  items: MenuItem[];
  onOpenChange(open: boolean, reason?: CloseReason): void;
  /** An entry is chosen. */
  onChange(key: string): void;
  /** The renderer's button it opens from: rendered as the menu's trigger. */
  children: ReactElement;
}

/** One entry of a navigation: a link, a group of entries, or a button
 *  opening a dialog the renderer draws. */
export interface NavigationEntry {
  /** Issued by the renderer, unique in the navigation. */
  key: string;
  label: string;
  /** The address a link leads to; a group has none. */
  href?: string;
  /** A group's entries, in order; a link has none. */
  items?: NavigationEntry[];
  /** Given, the entry has neither `href` nor `items`: its button opens a
   *  dialog the renderer draws, and is expanded while its key is in `open`. */
  opens?: "dialog";
  /** The entry is current: a link carries it as `aria-current` and
   *  `data-current`, a group's button as `data-current`. */
  current?: "page" | "true";
  /** The renderer's glyph for the entry, hidden from assistive technology:
   *  drawn before the label, and in a rail in place of its first letter. */
  icon?: ReactElement;
}

export interface NavigationProps {
  /** How big the navigation and its panels are drawn. */
  size: Size;
  /** Given, the navigation is a landmark this names; without it, none. */
  label?: string;
  /** In a row, in a column, or in a column of each top-level entry's first
   *  letter. A group opens a panel over the page in a row or a rail, and in
   *  place beneath its button in a column. */
  layout: "horizontal" | "vertical" | "rail";
  items: NavigationEntry[];
  /** Given, the group what does not fit a horizontal row moves into;
   *  without it, every entry stays in the row. */
  more?: { key: string; label: string };
  /** The keys of the open groups, in any order: a group is drawn open when its
   *  key is listed and every group holding it is open. */
  open: string[];
  /** Set on the root as given. */
  attributes?: Record<string, string>;
  onOpenChange(open: string[], reason?: CloseReason): void;
  /** A link is followed: the renderer moves to it. */
  onChange(key: string): void;
}

export interface TabsProps {
  /** How big the tabs are drawn. */
  size: Size;
  /** The tab list's accessible name. */
  label?: string;
  /** The tabs, in order, each a key and its finished text. */
  tabs: Option[];
  /** The chosen tab's key. */
  value: string;
  /** Whether the tabs fill the room they are in: the root and the shown panel then carry `data-fill="true"`. */
  fill: boolean;
  onChange(value: string): void;
  /** The chosen tab's content, and out of sight that of every tab chosen before: drawn in the one panel, which stays mounted as the choice changes. */
  children: ReactNode;
}

export interface TooltipProps {
  open: boolean;
  /** What it says. */
  label: string;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  /** The renderer's element it names: rendered as the tooltip's trigger. */
  children: ReactElement;
}

/** How a toast is announced: `danger` assertively, the others politely. */
export type ToastTone = "info" | "success" | "warning" | "danger";

/** One toast the toaster shows. */
export interface ToastItem {
  /** Issued by the renderer, unique among the items. */
  key: string;
  tone: ToastTone;
  /** The renderer's text and buttons: its `toast-text` and `toast-actions`. */
  children: ReactNode;
}

export interface ToasterProps {
  /** How big the toaster and its toasts are drawn. */
  size: Size;
  /** The toasts shown, oldest first; empty while none is up. */
  items: ToastItem[];
  /** The edge it sits at, and where along it. */
  side: "top" | "bottom";
  align: "start" | "center" | "end";
  /** The region's accessible name. */
  label: string;
  /** The accessible name of every toast's dismiss button. */
  dismissLabel: string;
  /** A toast is dismissed: `escape`, or `close` for its dismiss button and a swipe. */
  onDismiss(key: string, reason: CloseReason): void;
  /** True while the pointer is over the toaster or the focus is inside it. */
  onPauseChange(paused: boolean): void;
}

/** The semantic names of the glyphs the renderer draws. */
export type IconName =
  | "add"
  | "alert"
  | "attach"
  | "close"
  | "collapse"
  | "copy"
  | "delete"
  | "done"
  | "edit"
  | "expand"
  | "export"
  | "filter"
  | "go"
  | "loading"
  | "maximize"
  | "menu"
  | "more"
  | "next"
  | "panel-close"
  | "panel-open"
  | "previous"
  | "regenerate"
  | "remove"
  | "reset"
  | "send"
  | "sort-ascending"
  | "sort-descending"
  | "sortable"
  | "stop";

export interface IconProps {
  name: IconName;
}

/** The control set of `ui_react_controls-7`: a module implementing any of them
 *  exports each under its name. */
export interface Controls {
  TextInput: ComponentType<TextInputProps>;
  PasswordInput: ComponentType<PasswordInputProps>;
  NumberInput: ComponentType<NumberInputProps>;
  TextArea: ComponentType<TextAreaProps>;
  DateInput: ComponentType<DateInputProps>;
  DateTimeInput: ComponentType<DateTimeInputProps>;
  TimeInput: ComponentType<TimeInputProps>;
  TagsInput: ComponentType<TagsInputProps>;
  FileInput: ComponentType<FileInputProps>;
  DateRangeInput: ComponentType<DateRangeInputProps>;
  RangeCalendar: ComponentType<RangeCalendarProps>;
  Checkbox: ComponentType<CheckboxProps>;
  Switch: ComponentType<SwitchProps>;
  Slider: ComponentType<SliderProps>;
  OptionGroup: ComponentType<OptionGroupProps>;
  Select: ComponentType<SelectProps>;
  MultiSelect: ComponentType<MultiSelectProps>;
  Combobox: ComponentType<ComboboxProps>;
  Listbox: ComponentType<ListboxProps>;
  Dialog: ComponentType<DialogProps>;
  Drawer: ComponentType<DrawerProps>;
  Popover: ComponentType<PopoverProps>;
  Confirmation: ComponentType<ConfirmationProps>;
  Menu: ComponentType<MenuProps>;
  Tooltip: ComponentType<TooltipProps>;
  Toaster: ComponentType<ToasterProps>;
  Navigation: ComponentType<NavigationProps>;
  Tabs: ComponentType<TabsProps>;
  Icon: ComponentType<IconProps>;
}

export type ControlName = keyof Controls;
