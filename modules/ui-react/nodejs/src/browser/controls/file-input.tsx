import { Paperclip, Upload, X } from "lucide-react";
import { useState, type DragEvent } from "react";
import type { FileInputProps } from "../../contract/ui-react-controls.js";
import { aria, invalidMark } from "./shared.js";

/** Opens the browser's file picker; the input it asks is never in the page. */
function pickFiles(accept: string, multiple: boolean, take: (files: File[]) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = multiple;
  input.accept = accept;
  input.addEventListener("change", () => take([...(input.files ?? [])]), { once: true });
  input.click();
}

const hasFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");

/** Files chosen from the picker or dropped on the box, listed and removed one by one;
 *  it reports what was picked and dropped, and judges none of it. */
export function FileInput({ id, display, multiple, accept, files, chooseLabel, dropLabel, dropping, onFiles, onChange, disabled, ...semantics }: FileInputProps) {
  const [over, setOver] = useState(false);
  const choose = () => pickFiles(accept, multiple, onFiles);
  const look = {
    ...aria(semantics),
    id,
    type: "button" as const,
    disabled,
    onClick: choose,
  };
  return (
    <div
      role="group"
      data-telo-part="files"
      data-invalid={invalidMark(semantics.invalid)}
      data-size={semantics.size}
      onDragOver={(event) => {
        if (disabled || !hasFiles(event)) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        if (disabled || !hasFiles(event)) return;
        event.preventDefault();
        setOver(false);
        const dropped = [...event.dataTransfer.files];
        if (dropped.length > 0) onFiles(dropped);
      }}
    >
      {display === "dropzone" ? (
        <button {...look} data-telo-part="files-dropzone">
          <Upload data-telo-part="icon" aria-hidden="true" focusable="false" />
          {chooseLabel}
        </button>
      ) : (
        <button {...look} data-telo-part="files-choose">
          <Paperclip data-telo-part="icon" aria-hidden="true" focusable="false" />
          {chooseLabel}
        </button>
      )}
      {files.map((file) => (
        <div key={file.key} data-telo-part="file">
          <span data-telo-part="file-name">{file.name}</span>
          <span data-telo-part="file-size">{file.sizeText}</span>
          <button
            data-telo-part="file-remove"
            type="button"
            aria-label={file.removeLabel}
            disabled={disabled}
            onClick={() => onChange(files.filter((other) => other.key !== file.key))}
          >
            <X data-telo-part="icon" aria-hidden="true" focusable="false" />
          </button>
        </div>
      ))}
      {dropping || over ? <div data-telo-part="files-drop">{dropLabel}</div> : null}
    </div>
  );
}
