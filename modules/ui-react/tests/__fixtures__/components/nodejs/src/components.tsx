import { useHost } from "@telorun/ui-react";
import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import "./components.css";

/** A row's state as a pill. */
export function StatusPill({ done, label }: { done?: boolean; label?: string }) {
  return (
    <span className="fixture-pill" data-done={String(done === true)}>
      {label ?? (done ? "Done" : "Open")}
    </span>
  );
}

/** Holds state of its own, and throws when told to. */
export function Counter({ step, fail }: { step: number; fail?: boolean }) {
  const [count, setCount] = useState(0);
  if (fail) throw new Error("The counter was told to fail.");
  return (
    <button type="button" data-fixture="counter" data-step={step} onClick={() => setCount(count + step)}>
      {count}
    </button>
  );
}

/** Draws the nodes it is given, and holds unsaved input once asked to. */
export function NodeCanvas({ nodes }: { nodes: unknown[] }) {
  const host = useHost();
  const [held, setHeld] = useState(false);
  const [discarded, setDiscarded] = useState(0);
  useEffect(() => (held ? host.holdUnsaved(() => setDiscarded((count) => count + 1)) : undefined), [held]);
  return (
    <section data-fixture="canvas" data-discarded={discarded}>
      {host.draw(nodes)}
      <button type="button" data-fixture="hold" onClick={() => setHeld(!held)}>
        Hold
      </button>
      <button type="button" data-fixture="leave" onClick={() => host.navigate("/done")}>
        Leave
      </button>
    </section>
  );
}

/** Uses everything the host offers, one control per capability. */
export function HostProbe({ basePath }: { basePath: string }) {
  const host = useHost();
  const [chunks, setChunks] = useState<string[]>([]);
  const [status, setStatus] = useState<number>();
  const [changes, setChanges] = useState(0);
  const [listening, setListening] = useState(true);
  const [refused, setRefused] = useState("");
  const [flushed, setFlushed] = useState("");
  const [text, setText] = useState("");
  const measured = useRef<HTMLSpanElement>(null);
  const posted = useRef<{ dismiss(): void }>(undefined);

  useEffect(() => {
    if (!listening) return;
    return host.onChanged(basePath, () => setChanges((count) => count + 1));
  }, [listening, basePath]);

  const read = async () => {
    const response = await host.fetch(basePath);
    setStatus(response.status);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const received: string[] = [];
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      received.push(decoder.decode(part.value, { stream: true }));
    }
    setChunks(received);
  };

  const flush = () => {
    flushSync(() => setText("flushed"));
    // The DOM already holds the update when flushSync returns.
    setFlushed(measured.current?.textContent ?? "");
  };

  const external = () => {
    try {
      host.navigate("https://example.com/");
    } catch (error) {
      setRefused(error instanceof TypeError ? "TypeError" : String(error));
    }
  };

  return (
    <div data-fixture="probe">
      <span data-fixture="location">{host.location.path + host.location.search + host.location.hash}</span>
      <span data-fixture="keys">{Object.keys(host).join(",")}</span>
      <span data-fixture="href">{host.href("/done?x=1")}</span>
      <button type="button" data-fixture="toast" onClick={() => (posted.current = host.toast({ text: "Saved", link: { label: "Open", to: "/drafts/7" } }))}>toast</button>
      <button type="button" data-fixture="dismiss" onClick={() => posted.current?.dismiss()}>dismiss</button>
      <button type="button" data-fixture="query" onClick={() => host.navigate("?c=2")}>query</button>
      <button type="button" data-fixture="page" onClick={() => host.navigate("/done")}>page</button>
      <button type="button" data-fixture="nowhere" onClick={() => host.navigate("/nowhere")}>nowhere</button>
      <button type="button" data-fixture="replace" onClick={() => host.navigate("?c=3", { replace: true })}>replace</button>
      <button type="button" data-fixture="replace-page" onClick={() => host.navigate("/done", { replace: true })}>replace page</button>
      <button type="button" data-fixture="external" onClick={external}>external</button>
      <span data-fixture="refused">{refused}</span>
      <a data-fixture="anchor" href={host.href("/done")}>done</a>
      <a data-fixture="outside" href="https://example.com/">outside</a>
      <button type="button" data-fixture="read" onClick={read}>read</button>
      <span data-fixture="status">{status}</span>
      <span data-fixture="chunks">{chunks.join("|")}</span>
      <button type="button" data-fixture="notify" onClick={() => host.notifyChanged(basePath)}>notify</button>
      <button type="button" data-fixture="stop" onClick={() => setListening(false)}>stop</button>
      <span data-fixture="changes">{changes}</span>
      <button type="button" data-fixture="flush" onClick={flush}>flush</button>
      <span data-fixture="text" ref={measured}>{text}</span>
      <span data-fixture="flushed">{flushed}</span>
      {createPortal(<div data-fixture="portal">in a portal</div>, document.body)}
    </div>
  );
}

/** Holds a note of its own, unsaved from the first letter until it is saved, beside the address and the project it is given. */
export function Notepad({ url, project }: { url?: string; project?: string }) {
  const host = useHost();
  const [note, setNote] = useState("");
  const clear = useRef<() => void>(undefined);
  const write = (text: string) => {
    clear.current ??= host.holdUnsaved();
    setNote(text);
  };
  const save = () => {
    clear.current?.();
    clear.current = undefined;
  };
  return (
    <div data-fixture="notepad" data-url={url ?? "none"} data-project={project ?? "none"} data-query={host.location.search}>
      <input data-fixture="note" value={note} onChange={(event) => write(event.target.value)} />
      <button type="button" data-fixture="save" onClick={save}>save</button>
    </div>
  );
}
