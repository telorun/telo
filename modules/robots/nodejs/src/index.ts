// Controller entry points. Each kind's `controllers:` candidate selects one of
// these by PURL fragment, so the whole module is one bundle.
export * as Parse from "./parse-controller.js";
export * as Fetch from "./fetch-controller.js";
export { Allows, CrawlDelay } from "./callable-controllers.js";

// What another module's controller calls, as the `@telorun/robots` specifier.
export { ERR_ROBOTS_URL_INVALID, fetchRules, type RobotsFetch, type RobotsFetchOptions } from "./fetch-rules.js";
export type { Availability, IgnoredLine, IgnoredReason, RobotsGroup, Rules } from "./rules.js";
