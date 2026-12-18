/**
 * Whether a capability is in the `Telo.Executable` lineage — "control can be
 * transferred to this", with call arguments. Read by the slot-acceptance check
 * and by the CEL scope rule (`inputs` exists only where a call's arguments do).
 *
 * Browser-safe: no Node built-ins.
 */
import { rolesUnder } from "./capability-roster.js";

const EXECUTABLE = "Telo.Executable";

/** Does this capability name `Telo.Executable` or a role beneath it? Read
 *  from the capability roster, never from a name list or a registry. */
export function isExecutableCapability(capability: string): boolean {
  return capability === EXECUTABLE || rolesUnder(EXECUTABLE).includes(capability);
}
