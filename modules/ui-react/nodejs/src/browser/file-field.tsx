import { useContext, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Semantics } from "../contract/ui-react-controls.js";
import { sizeText } from "./byte-size.js";
import { useControls } from "./effective-controls.js";
import { admit, type FileFinding } from "./file-admission.js";
import { FileDropsContext, type DropField } from "./file-drops.js";
import { ChosenFiles, nextFileKey, type HeldFile } from "./file-entry.js";
import { pickerFilter } from "./media-types.js";
import type { Field } from "./record-fields.js";
import { RendererContext } from "./renderer-context.js";
import { useInView } from "./sight.js";
import { useSay, useText, type Say } from "./texts.js";
import type { OwnText } from "./ui-error.js";

/** A refusal as the text naming it, `ui`'s validation text of its keyword. */
function refusalText(finding: FileFinding, lang: string): OwnText {
  switch (finding.keyword) {
    case "mediaTypes":
      return { key: "mediaTypes", values: { name: finding.params.name, allowed: finding.params.allowed.join(", ") } };
    case "maxBytes":
      return { key: "maxBytes", values: { name: finding.params.name, limit: sizeText(finding.params.limit, lang) } };
    case "maxItems":
      return { key: "maxItems", values: { limit: finding.params.limit } };
  }
}

/** What a file field's last pick or drop refused, worded, to be drawn after the model's own findings. */
export const refusalsOf = (value: ChosenFiles, say: Say): string[] => value.refusals.map((text) => say(text.key, text.values));

/** A file field's control: the files it holds are listed, and what is picked or dropped on it is admitted or refused here. */
export function FileField({
  field,
  semantics,
  value,
  maxItems,
  wrapper,
  onChange,
}: {
  field: Field;
  semantics: Semantics;
  value: ChosenFiles;
  /** The model's `maxItems` of a list property. */
  maxItems: number | null;
  /** The element the field is drawn in, where a drop on the window finds it. */
  wrapper: RefObject<HTMLElement | null>;
  onChange: (next: ChosenFiles) => void;
}) {
  const control = useControls();
  const FileInput = control("FileInput");
  const say = useSay();
  const text = useText();
  const { lang } = useContext(RendererContext);
  const drops = useContext(FileDropsContext);
  const shown = useInView();
  const [dropping, setDropping] = useState(false);
  const multiple = field.multiple === true;
  const mediaTypes = field.mediaTypes ?? null;

  const take = (picked: File[]) => {
    if (picked.length === 0) return;
    const held = new Map(value.items.map((item) => [item.file, item]));
    const { value: kept, findings } = admit({ multiple, mediaTypes, maxBytes: field.maxBytes ?? null, maxItems }, value.items.map((item) => item.file), picked);
    const items: HeldFile[] = kept.map((file) => held.get(file) ?? { key: nextFileKey(), file });
    onChange(new ChosenFiles(items, findings.map((finding) => refusalText(finding, lang))));
  };
  const latest = useRef({ take, shown });
  latest.current = { take, shown };
  const entry = useMemo<DropField>(
    () => ({
      element: () => wrapper.current,
      shown: () => latest.current.shown,
      take: (files) => latest.current.take(files),
      dropping: setDropping,
    }),
    [],
  );
  useEffect(() => drops.register(entry), [drops, entry]);
  useEffect(() => {
    const element = wrapper.current;
    const used = () => drops.use(entry);
    element?.addEventListener("focusin", used);
    return () => element?.removeEventListener("focusin", used);
  }, [drops, entry]);

  return (
    <FileInput
      {...semantics}
      label={text(field.label)}
      display={field.display ?? "button"}
      multiple={multiple}
      accept={(pickerFilter(mediaTypes) ?? []).join(",")}
      files={value.items.map(({ key, file }) => ({ key, name: file.name, sizeText: sizeText(file.size, lang), removeLabel: say("fileRemove", { name: file.name }) }))}
      chooseLabel={say(multiple ? "fileChooseMultiple" : "fileChoose")}
      dropLabel={say(multiple ? "fileDropMultiple" : "fileDrop")}
      dropping={dropping}
      onFiles={(files) => {
        drops.use(entry);
        take(files);
      }}
      onChange={(files) => {
        drops.use(entry);
        const left = new Set(files.map((file) => file.key));
        onChange(new ChosenFiles(value.items.filter((item) => left.has(item.key))));
      }}
    />
  );
}
