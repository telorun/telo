import { useEffect, useState, type ReactNode } from "react";
import { DashboardDocument, DocumentError } from "./dashboard-document.js";
import { Refusal, type DashboardRequests } from "./dashboard-requests.js";
import type { Say } from "./editor-context.js";
import { EditorDialog } from "./editor-dialog.js";

interface TextProps {
  /** The text as it stands. */
  readonly held: string;
  /** What a file of it is called. */
  readonly name: string;
  readonly requests: DashboardRequests;
  readonly say: Say;
  readonly onApply: (next: DashboardDocument) => void;
  readonly onTyped?: (text: string) => void;
  /** Further buttons. */
  readonly children?: ReactNode;
}

/** What the server says of a text that is more than is followed here. */
async function refusalOf(requests: DashboardRequests, text: string, say: Say): Promise<string> {
  try {
    await requests.preview(text, {});
    return say("tooMuch");
  } catch (error) {
    return error instanceof Refusal ? (error.issues[0]?.message ?? error.message) : say("unanswered");
  }
}

function DocumentText({ held, name, requests, say, onApply, onTyped, children }: TextProps) {
  const [text, setText] = useState(held);
  const [said, setSaid] = useState<string>();
  const apply = () => {
    try {
      onApply(DashboardDocument.parse(text));
    } catch (error) {
      if (!(error instanceof DocumentError)) throw error;
      if (error.tooMuch) void refusalOf(requests, text, say).then(setSaid);
      else setSaid(say("notReadable", { reason: error.line === undefined ? error.message : `${error.line}: ${error.message}` }));
    }
  };
  const download = () => {
    const address = URL.createObjectURL(new Blob([text], { type: "application/yaml" }));
    const link = Object.assign(document.createElement("a"), { href: address, download: `${name}.yaml` });
    link.click();
    URL.revokeObjectURL(address);
  };
  return (
    <>
      <textarea
        className="telo-dashboard-source"
        aria-label={say("text")}
        rows={20}
        spellCheck={false}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          onTyped?.(event.target.value);
        }}
      />
      <p role="status">{said}</p>
      <div className="telo-dashboard-buttons">
        <button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setSaid(say("copied")), (error: unknown) => setSaid(String(error)))}>
          {say("copyText")}
        </button>
        <button type="button" onClick={download}>
          {say("download")}
        </button>
        <button type="button" disabled={text === held} onClick={apply}>
          {say("useText")}
        </button>
        {children}
      </div>
    </>
  );
}

/** The dashboard as YAML: to take away, or to be replaced by one pasted here. */
export function DocumentTextDialog({ onClose, ...text }: TextProps & { onClose: () => void }) {
  const { say } = text;
  return (
    <EditorDialog title={say("text")} onClose={onClose}>
      <p className="telo-dashboard-muted">{say("textHint")}</p>
      <DocumentText {...text}>
        <button type="button" onClick={onClose}>
          {say("close")}
        </button>
      </DocumentText>
    </EditorDialog>
  );
}

/** A stored text no form can show, to be changed until one can. */
export function UnreadableDocument({ reasons, hold, ...text }: Omit<TextProps, "onTyped" | "children"> & { reasons: readonly string[]; hold: () => () => void }) {
  const { say, held } = text;
  const [typed, setTyped] = useState(held);
  const edited = typed !== held;
  useEffect(() => (edited ? hold() : undefined), [edited]);
  return (
    <div className="telo-dashboard-editor">
      <p role="alert">{say("textOnly")}</p>
      {reasons.map((reason, index) => (
        <p key={index} className="telo-dashboard-issue">
          {reason}
        </p>
      ))}
      <DocumentText {...text} onTyped={setTyped} />
    </div>
  );
}
