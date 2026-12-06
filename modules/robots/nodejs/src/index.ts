// Controller entry points. Each kind's `controllers:` candidate selects one of
// these by PURL fragment, so the whole module is one bundle.
export * as Parse from "./parse-controller.js";
export { Allows, CrawlDelay } from "./callable-controllers.js";
