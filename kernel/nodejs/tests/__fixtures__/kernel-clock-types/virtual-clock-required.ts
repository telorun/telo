// A kernel's clock announces its moves; a bare clock does not, so a child could not mirror it.
import { HOST_CLOCK, ManualClock } from "@telorun/sdk";
import type { KernelOptions } from "../../../src/kernel.js";

const manual: KernelOptions = { sources: [], clock: new ManualClock(0) };
// @ts-expect-error a clock that never says when it moves cannot be served to a child
const bare: KernelOptions = { sources: [], clock: HOST_CLOCK };

export { bare, manual };
