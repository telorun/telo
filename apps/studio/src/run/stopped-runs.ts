import { LOCAL_PREFIXES } from "../storage-keys";
import { rememberedRunIds } from "./remembered-run-ids";

/** The runs the user stopped here, by the runner's run id. The runner's replay
 *  says only that a run ended, with a code or a signal, so a reload could not
 *  tell a Stop from a failure without this. */
const stopped = rememberedRunIds(LOCAL_PREFIXES.stoppedRuns, "stopped runs");

/** The run ids stopped from this workspace's session. */
export const stoppedRuns = stopped.get;

/** Remember that the user stopped this run. */
export const rememberStoppedRun = (workspaceKey: string, sessionId: string, runId: string): void =>
  stopped.remember(workspaceKey, sessionId, [runId]);
