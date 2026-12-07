import type { Deployment, Variable } from "@telorun/deploy-protocol";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { deployRefusalWords } from "../../deploy/deploy-refusals";
import { NOT_ISOLATED_NOTICE, isolationOf } from "../../deploy/deploy-isolation";
import { environmentStateText } from "../../deploy/environment-state";
import { followDeployment, followLogs } from "../../deploy/deploy-stream";
import { locateDiagnostics, type LocatedDiagnostic } from "../../deploy/source-diagnostics";
import { logLineText } from "../../deploy/log-line";
import type { EnvironmentView } from "../../deploy/use-deployments";
import { pathJoin } from "../../loader/paths";
import { useDiagnosticsContext } from "../diagnostics/DiagnosticsContext";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

type Panel = "history" | "logs" | "variables";

const MAX_LOG_LINES = 500;

/**
 * One environment of the application: where it runs, its address, what it is doing and the actions a
 * deployer takes — history, logs followed live, variables (names only), rollback, and Resume for a
 * suspended one. Targets, tokens and removing an app stay in the CLI and on the host.
 */
export function EnvironmentPanel({ view, onChanged, rootDir }: { view: EnvironmentView; onChanged: () => void; rootDir?: string }) {
  const { controlPlane, environment, stage, project } = view;
  const client = controlPlane.client;
  const [panel, setPanel] = useState<Panel | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isolated, setIsolated] = useState<boolean | null>(null);
  const rollbackable = client.supports("rollback");

  useEffect(() => {
    const control = new AbortController();
    isolationOf(client, environment.placement, control.signal).then(
      (answer) => setIsolated(answer),
      (error: unknown) => {
        if (!control.signal.aborted) setMessage(deployRefusalWords(error));
      },
    );
    return () => control.abort();
  }, [client, environment.placement]);

  const act = useCallback(
    async (what: string, work: () => Promise<void>) => {
      setBusy(what);
      setMessage(null);
      try {
        await work();
        onChanged();
      } catch (error) {
        setMessage(deployRefusalWords(error));
      } finally {
        setBusy(null);
      }
    },
    [onChanged],
  );

  const resume = () => act("resume", async () => void (await client.call("resume", { path: { environment: environment.id } })));
  const rollback = () =>
    act("rollback", async () => {
      client.requireFor("rollback");
      const started = (await client.call("rollback", { path: { environment: environment.id }, body: {}, idempotencyKey: crypto.randomUUID() })).body;
      const finished = await followDeployment(client, started, (event) => setMessage(`${event.status}${event.message ? `  ${event.message}` : ""}`));
      setMessage(finished.status === "healthy" ? "Rolled back." : `The rollback ${finished.status}${finished.error ? `: ${finished.error.message} (${finished.error.code})` : "."}`);
    });

  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950" aria-label={`${stage.name} environment`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{stage.name}</span>
        <span className="text-xs text-muted-foreground">
          {project.name} at {controlPlane.name}
        </span>
        <span className="flex-1" />
        <span className="text-xs">{environmentStateText(environment)}</span>
        {environment.readyReplicas !== null && (
          <span className="text-xs text-muted-foreground">
            {environment.readyReplicas}/{environment.replicas} ready
          </span>
        )}
      </div>
      {environment.url && (
        <a className="mt-1 block break-all text-xs text-blue-600 hover:underline dark:text-blue-400" href={environment.url} target="_blank" rel="noreferrer">
          {environment.url}
        </a>
      )}
      {environment.configurationChanged && (
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Saved values are not deployed yet; deploy again to apply them.</p>
      )}
      {isolated === false && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{NOT_ISOLATED_NOTICE}</p>}
      <div className="mt-2 flex flex-wrap gap-1">
        {environment.suspended && client.supports("suspend") && (
          <Button size="xs" onClick={() => void resume()} disabled={busy !== null}>
            {busy === "resume" && <Loader2 className="animate-spin" />}
            Resume
          </Button>
        )}
        {rollbackable && environment.currentDeploymentId !== null && (
          <Button size="xs" variant="outline" onClick={() => void rollback()} disabled={busy !== null || environment.suspended}>
            {busy === "rollback" && <Loader2 className="animate-spin" />}
            Roll back
          </Button>
        )}
        {(["history", "logs", "variables"] as const).map((name) => (
          <Button key={name} size="xs" variant="ghost" onClick={() => setPanel(panel === name ? null : name)}>
            {panel === name ? <ChevronDown /> : <ChevronRight />}
            {name === "history" ? "History" : name === "logs" ? "Logs" : "Variables"}
          </Button>
        ))}
      </div>
      {message && <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{message}</p>}
      {panel === "history" && <HistoryPanel view={view} rootDir={rootDir} />}
      {panel === "logs" && <LogsPanel view={view} />}
      {panel === "variables" && <VariablesPanel view={view} onChanged={onChanged} />}
    </section>
  );
}

function Failure({ message }: { message: string }) {
  return <p className="whitespace-pre-wrap text-xs text-destructive">{message}</p>;
}

/** A diagnostic of a source's build; a file of the workspace opens at its line. */
function BuildDiagnostic({ diagnostic, rootDir }: { diagnostic: LocatedDiagnostic; rootDir?: string }) {
  const navigate = useDiagnosticsContext()?.navigate;
  const text = `${diagnostic.message}${diagnostic.code ? ` (${diagnostic.code})` : ""}`;
  if (diagnostic.file === null || rootDir === undefined || !navigate) {
    return <li className="w-full text-destructive">{diagnostic.file !== null ? `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ` : ""}{text}</li>;
  }
  const line = diagnostic.line === null ? undefined : diagnostic.line - 1;
  const character = diagnostic.column === null ? 0 : diagnostic.column - 1;
  return (
    <li className="w-full text-destructive">
      <button
        type="button"
        className="font-mono underline"
        onClick={() => navigate(pathJoin(rootDir, diagnostic.file!), line === undefined ? undefined : { start: { line, character }, end: { line, character } })}
      >
        {diagnostic.file}:{diagnostic.line}:{diagnostic.column}
      </button>{" "}
      {text}
    </li>
  );
}

function HistoryPanel({ view, rootDir }: { view: EnvironmentView; rootDir?: string }) {
  const { client } = view.controlPlane;
  const [items, setItems] = useState<Deployment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const control = new AbortController();
    client.call("listDeployments", { path: { environment: view.environment.id }, query: { limit: 20 }, signal: control.signal }).then(
      ({ body }) => setItems([...body.items]),
      (cause: unknown) => {
        if (!control.signal.aborted) setError(deployRefusalWords(cause));
      },
    );
    return () => control.abort();
  }, [client, view.environment.id, view.environment.latestDeploymentId]);
  if (error) return <Failure message={error} />;
  if (!items) return <p className="mt-2 text-xs text-muted-foreground">Reading history…</p>;
  if (items.length === 0) return <p className="mt-2 text-xs text-muted-foreground">Nothing was deployed here yet.</p>;
  return (
    <ul className="mt-2 space-y-1 text-xs" aria-label="Deployment history">
      {items.map((deployment) => (
        <li key={deployment.id} className="flex flex-wrap gap-x-2">
          <span className={deployment.id === view.environment.currentDeploymentId ? "font-semibold" : ""}>{deployment.status}</span>
          <span className="text-muted-foreground">{deployment.trigger}</span>
          <span className="text-muted-foreground">{new Date(deployment.createdAt).toLocaleString()}</span>
          {deployment.provenance?.commit ? (
            <span className="font-mono">{deployment.provenance.commit.slice(0, 8)}{deployment.provenance.dirty ? " dirty" : ""}</span>
          ) : (
            <span>not from git</span>
          )}
          {deployment.runtime && <span className="text-muted-foreground">telo {deployment.runtime.telo}</span>}
          {deployment.error && <span className="text-destructive">{deployment.error.message} ({deployment.error.code})</span>}
          {deployment.error?.code === "preparation_failed" && (
            <ul className="w-full space-y-0.5 pl-3" aria-label="Build diagnostics">
              {locateDiagnostics(deployment.error).map((diagnostic, index) => (
                <BuildDiagnostic key={index} diagnostic={diagnostic} rootDir={rootDir} />
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function LogsPanel({ view }: { view: EnvironmentView }) {
  const { client } = view.controlPlane;
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!client.supports("logs")) {
      setError("This server serves no logs.");
      return;
    }
    const control = new AbortController();
    setLines([]);
    followLogs(
      client,
      view.environment.id,
      { tail: 200, follow: true },
      (event) => {
        const text = logLineText(event);
        if (text !== null) setLines((prev) => [...prev, text].slice(-MAX_LOG_LINES));
      },
      control.signal,
    ).catch((cause: unknown) => {
      if (!control.signal.aborted) setError(deployRefusalWords(cause));
    });
    return () => control.abort();
  }, [client, view.environment.id]);
  useEffect(() => end.current?.scrollIntoView?.({ block: "end" }), [lines]);
  if (error) return <Failure message={error} />;
  return (
    <pre className="mt-2 max-h-64 overflow-auto rounded bg-muted p-2 text-xs" aria-label="Logs">
      {lines.length === 0 ? "No output yet." : lines.join("\n")}
      <div ref={end} />
    </pre>
  );
}

/** Variable names and whether they are secret; a value is typed to be set and never shown. */
function VariablesPanel({ view, onChanged }: { view: EnvironmentView; onChanged: () => void }) {
  const { client } = view.controlPlane;
  const [items, setItems] = useState<Variable[] | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [secret, setSecret] = useState(false);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!client.supports("variables")) {
      setError("This server serves no variables.");
      return;
    }
    const control = new AbortController();
    client.call("listVariables", { path: { environment: view.environment.id }, query: { limit: 100 }, signal: control.signal }).then(
      ({ body, etag }) => {
        setItems([...body.items]);
        setRevision(etag);
      },
      (cause: unknown) => {
        if (!control.signal.aborted) setError(deployRefusalWords(cause));
      },
    );
    return () => control.abort();
  }, [client, view.environment.id, reads]);

  const write = async (body: { set?: Record<string, { value: string; secret?: boolean }>; unset?: string[] }) => {
    setError(null);
    try {
      await client.call("writeVariables", { path: { environment: view.environment.id }, body, ...(revision ? { ifMatch: revision } : {}) });
      setValue("");
      setName("");
      setReads((n) => n + 1);
      onChanged();
    } catch (cause) {
      setError(deployRefusalWords(cause));
    }
  };
  if (!items) return error ? <Failure message={error} /> : <p className="mt-2 text-xs text-muted-foreground">Reading variables…</p>;
  return (
    <div className="mt-2 space-y-2">
      {error && <Failure message={error} />}
      <ul className="space-y-1 text-xs" aria-label="Variables">
        {items.length === 0 && <li className="text-muted-foreground">No variables set.</li>}
        {items.map((variable) => (
          <li key={variable.name} className="flex items-center gap-2">
            <span className="font-mono">{variable.name}</span>
            {variable.secret && <span className="text-muted-foreground">secret</span>}
            <span className="flex-1" />
            <Button size="xs" variant="ghost" onClick={() => void write({ unset: [variable.name] })}>
              Unset
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-1">
        <Input className="h-7 w-40" placeholder="NAME" aria-label="Variable name" value={name} onChange={(event) => setName(event.target.value)} />
        <Input className="h-7 w-48" type="password" placeholder="value" aria-label="Variable value" value={value} onChange={(event) => setValue(event.target.value)} autoComplete="off" />
        <label className="flex items-center gap-1 text-xs">
          <input type="checkbox" checked={secret} onChange={(event) => setSecret(event.target.checked)} /> secret
        </label>
        <Button size="xs" disabled={name === ""} onClick={() => void write({ set: { [name]: { value, ...(secret ? { secret: true } : {}) } } })}>
          Set
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">Values take effect at the next deployment and are never shown.</p>
    </div>
  );
}
