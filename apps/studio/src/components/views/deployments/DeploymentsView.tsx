import { useDeployHosts } from "../../../deploy/control-planes";
import { useDeployments, type DeploymentsContext } from "../../../deploy/use-deployments";
import { Button } from "../../ui/button";
import { EnvironmentPanel } from "../../deploy/EnvironmentPanel";

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-1 items-center justify-center p-6">
      <p className="max-w-md whitespace-pre-wrap text-center text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

/**
 * What the application runs in each environment of its `telo-workspace.yaml`: the address, the history,
 * the logs, the variables, rollback, and Resume for a suspended environment. Deploying is Deploy to…;
 * targets, tokens and removing an app stay in the CLI and on the host.
 */
export function DeploymentsView({ context, onDeploy }: { context: DeploymentsContext; onDeploy: () => void }) {
  const { state, reload } = useDeployments(context);
  const hosts = useDeployHosts();
  const name = context.application.name;
  // A server that runs the user's apps but lets them deploy none says so, in place of a sign-in.
  const withoutAccess = hosts.withoutAccess.map((host) => host.words).join("\n");
  if (state.status === "loading") return <Notice>Reading where {name} runs…</Notice>;
  if (state.status === "signed-out") {
    return <Notice>{withoutAccess || `Sign in to a server to see where ${name} runs.`}</Notice>;
  }
  if (state.status === "failed") return <Notice>{state.message}</Notice>;
  if (state.status === "undeployed") {
    if (withoutAccess) return <Notice>{withoutAccess}</Notice>;
    return (
      <div className="flex h-full flex-1 flex-col items-center justify-center gap-3 p-6">
        <p className="max-w-md text-center text-sm text-muted-foreground">
          {name} is not deployed from this workspace yet. Deploy to… records where in telo-workspace.yaml.
        </p>
        <Button onClick={onDeploy}>Deploy to…</Button>
      </div>
    );
  }
  return (
    <div className="flex-1 space-y-3 overflow-y-auto bg-zinc-50 p-4 dark:bg-zinc-900">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="text-sm font-semibold text-foreground">{name}</span>
        <span className="flex-1" />
        <Button size="xs" variant="outline" onClick={reload}>
          Refresh
        </Button>
        <Button size="xs" onClick={onDeploy}>
          Deploy to…
        </Button>
      </div>
      {state.notes.map((note) => (
        <p key={note} className="text-xs text-amber-700 dark:text-amber-300">
          {note}
        </p>
      ))}
      {state.views.length === 0 ? (
        <p className="text-sm text-muted-foreground">{name} runs in none of this workspace&apos;s environments yet.</p>
      ) : (
        state.views.map((view) => <EnvironmentPanel key={view.key} view={view} onChanged={reload} rootDir={context.rootDir} />)
      )}
    </div>
  );
}
