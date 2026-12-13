import { LOCAL_PREFIXES } from "../storage-keys";
import { rememberedRunIds } from "./remembered-run-ids";

/** The runs a workspace's run history was cleared of, by the runner's run id,
 *  so the replay after a reload does not show them again. */
const cleared = rememberedRunIds(LOCAL_PREFIXES.clearedRuns, "cleared runs");

/** The run ids cleared from the workspace's history of this session. */
export const clearedRuns = cleared.get;

/** Remember that the workspace's history of this session was cleared of these runs. */
export const rememberClearedRuns = cleared.remember;
