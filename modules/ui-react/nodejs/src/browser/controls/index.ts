/**
 * The built-in controls: the reference implementation of `ui_react_controls-7`,
 * drawn wherever no theme replaces a control. This directory is the only part
 * of the renderer that reaches the interactive primitives, the icon set and the
 * browser's own entry elements.
 */
import type { Controls } from "../../contract/ui-react-controls.js";
import { Checkbox, OptionGroup, Slider, Switch } from "./choice.js";
import { Combobox } from "./combobox.js";
import { DateRangeInput } from "./date-range-input.js";
import { DateInput, DateTimeInput, NumberInput, PasswordInput, TextArea, TextInput, TimeInput } from "./entry.js";
import { FileInput } from "./file-input.js";
import { Icon } from "./icon.js";
import { Listbox } from "./listbox.js";
import { Menu } from "./menu.js";
import { Navigation } from "./navigation.js";
import { RangeCalendar } from "./range-calendar.js";
import { Confirmation, Dialog, Drawer, Popover } from "./overlays.js";
import { MultiSelect, Select } from "./select.js";
import { Tabs } from "./tabs.js";
import { TagsInput } from "./tags-input.js";
import { Toaster } from "./toaster.js";
import { Tooltip } from "./tooltip.js";

export const BUILT_IN_CONTROLS: Controls = {
  TextInput,
  PasswordInput,
  NumberInput,
  TextArea,
  DateInput,
  DateTimeInput,
  TimeInput,
  TagsInput,
  FileInput,
  DateRangeInput,
  RangeCalendar,
  Checkbox,
  Switch,
  Slider,
  OptionGroup,
  Select,
  MultiSelect,
  Combobox,
  Listbox,
  Dialog,
  Drawer,
  Popover,
  Confirmation,
  Menu,
  Tooltip,
  Toaster,
  Navigation,
  Tabs,
  Icon,
};
