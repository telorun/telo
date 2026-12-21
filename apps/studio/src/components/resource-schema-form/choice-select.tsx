import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "../ui/select";

export interface Choice {
  /** What the choice writes. The empty string is a real choice ("(none)"). */
  value: string;
  label: ReactNode;
}

export interface ChoiceGroup {
  label: string;
  choices: Choice[];
}

interface ChoiceSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  choices: Array<Choice | ChoiceGroup>;
  /** Shown while `value` is the empty string and no choice has it. */
  placeholder?: string;
  id?: string;
  "aria-label"?: string;
  disabled?: boolean;
  onBlur?: () => void;
  /** The trigger's classes, over the compact form look. */
  className?: string;
}

// Radix reads an item with the empty value as "no selection", so the empty
// choice travels under a name of its own.
const EMPTY = "\u0000choice:empty";
const toItem = (value: string) => (value === "" ? EMPTY : value);
const fromItem = (value: string) => (value === EMPTY ? "" : value);

const isGroup = (entry: Choice | ChoiceGroup): entry is ChoiceGroup => "choices" in entry;

/**
 * The form's drop-down: Radix's select in the compact size a form row has. It
 * replaces the browser's own `<select>`, whose list is unstyled, cannot hold more
 * than a line of text and looks different on every platform.
 */
export function ChoiceSelect({
  value,
  onValueChange,
  choices,
  placeholder,
  id,
  "aria-label": ariaLabel,
  disabled,
  onBlur,
  className,
}: ChoiceSelectProps) {
  const item = (choice: Choice) => (
    <SelectItem
      key={choice.value}
      value={toItem(choice.value)}
      className="py-0.5 text-xs"
    >
      {choice.label}
    </SelectItem>
  );
  // With no choice holding the empty value, the empty string is "nothing chosen".
  const holdsEmpty = choices.some((entry) =>
    isGroup(entry) ? entry.choices.some((c) => c.value === "") : entry.value === "",
  );
  return (
    <Select
      value={value === "" && !holdsEmpty ? "" : toItem(value)}
      onValueChange={(next) => onValueChange(fromItem(next))}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        onBlur={onBlur}
        size="sm"
        className={cn(
          "w-fit max-w-full min-w-0 gap-1 rounded border-zinc-300 bg-white py-0.5 pr-1 pl-2 text-xs data-[size=sm]:h-auto data-[size=sm]:min-h-[26px] data-[size=sm]:rounded dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100",
          className,
        )}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      {/* Item-aligned: the list opens with the chosen option over the trigger. */}
      <SelectContent position="item-aligned">
        {choices.map((entry, index) =>
          isGroup(entry) ? (
            <SelectGroup key={`${entry.label}:${index}`}>
              <SelectLabel className="text-[11px]">{entry.label}</SelectLabel>
              {entry.choices.map(item)}
            </SelectGroup>
          ) : (
            item(entry)
          ),
        )}
      </SelectContent>
    </Select>
  );
}
