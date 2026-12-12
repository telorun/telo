import { HOST_CLOCK } from "../src/index.js";
import { describeClockContract } from "./clock-contract.js";

// Real time is what this clock is, so the contract waits on it.
describeClockContract("HOST_CLOCK", {
  make: () => HOST_CLOCK,
  // Armed after the clock's own timers, so it fires after every one due within `ms`.
  pass: (clock, ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
